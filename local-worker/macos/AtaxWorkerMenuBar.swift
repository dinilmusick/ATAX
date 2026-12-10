import Cocoa
import Foundation

struct WorkerStateSnapshot: Decodable {
    let pid: Int32?
    let workerId: String?
    let serverUrl: String?
    let serverUrls: [String]?
    let status: String?
    let currentJobId: String?
    let draining: Bool?
    let eventMode: String?
    let lastError: String?
    let updatedAt: String?
}

enum ResolvedWorkerPhase {
    case offline
    case starting
    case idle
    case busy
    case draining
    case stopping
    case error
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private var statusItem: NSStatusItem!
    private var menu = NSMenu()

    private let repoDir: String
    private let workerCtlPath: String
    private let workspaceDir: String
    private let plistPath: String
    private let stateFilePath: String
    private let pidFilePath: String
    private let outLogPath: String
    private let errLogPath: String
    private let launchAgentsDir: String

    private var workspaceDirFd: Int32 = -1
    private var workspaceSource: DispatchSourceFileSystemObject?
    private var launchAgentsFd: Int32 = -1
    private var launchAgentsSource: DispatchSourceFileSystemObject?
    private var pidSource: DispatchSourceProcess?
    private var watchedPid: Int32 = -1

    private var phase: ResolvedWorkerPhase = .offline
    private var snapshot: WorkerStateSnapshot?
    private var transitionInFlight: String? = nil // "starting" | "stopping" | nil

    private let defaultsLeftClickToggleKey = "AtaxLeftClickTogglesWorker"

    override init() {
        let fm = FileManager.default
        let home = fm.homeDirectoryForCurrentUser.path
        let plistInfo = Bundle.main.infoDictionary ?? [:]

        let configuredRepo = plistInfo["AtaxRepoDir"] as? String
        let fallbackRepos = [
            configuredRepo,
            "\(home)/Desktop/Projects/Javascript/ATAX",
            "\(home)/ATAX",
        ].compactMap { $0 }

        self.repoDir = fallbackRepos.first(where: {
            fm.isExecutableFile(atPath: "\($0)/local-worker/worker-ctl.sh")
                || fm.fileExists(atPath: "\($0)/local-worker/worker-ctl.sh")
        }) ?? "\(home)/ATAX"

        self.workerCtlPath = "\(self.repoDir)/local-worker/worker-ctl.sh"
        self.workspaceDir = (plistInfo["AtaxWorkspaceDir"] as? String)
            ?? ProcessInfo.processInfo.environment["ATAX_WORKSPACE_DIR"]
            ?? "\(home)/atax-workspaces"
        self.plistPath = "\(home)/Library/LaunchAgents/com.atax.local-worker.plist"
        self.launchAgentsDir = "\(home)/Library/LaunchAgents"
        self.stateFilePath = "\(self.workspaceDir)/.atax-worker-state.json"
        self.pidFilePath = "\(self.workspaceDir)/.atax-worker.pid"
        self.outLogPath = "\(home)/Library/Logs/atax-local-worker.log"
        self.errLogPath = "\(home)/Library/Logs/atax-local-worker.err.log"

        UserDefaults.standard.register(defaults: [defaultsLeftClickToggleKey: true])
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        menu.delegate = self

        if let button = statusItem.button {
            button.target = self
            button.action = #selector(handleStatusBarClick(_:))
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        }

        ensureDirWatchers()
        refreshStateAndUI()
    }

    func applicationWillTerminate(_ notification: Notification) {
        workspaceSource?.cancel()
        launchAgentsSource?.cancel()
        pidSource?.cancel()
    }

    private var leftClickToggles: Bool {
        get { UserDefaults.standard.bool(forKey: defaultsLeftClickToggleKey) }
        set { UserDefaults.standard.set(newValue, forKey: defaultsLeftClickToggleKey) }
    }

    // MARK: - Kernel Zero-Polling File & Process Watchers

    private func ensureDirWatchers() {
        let fm = FileManager.default
        if !fm.fileExists(atPath: workspaceDir) {
            try? fm.createDirectory(atPath: workspaceDir, withIntermediateDirectories: true)
        }
        if workspaceSource == nil {
            let fd = open(workspaceDir, O_EVTONLY)
            if fd >= 0 {
                workspaceDirFd = fd
                let src = DispatchSource.makeFileSystemObjectSource(
                    fileDescriptor: fd,
                    eventMask: [.write, .rename, .delete, .extend, .attrib],
                    queue: .main
                )
                src.setEventHandler { [weak self] in
                    self?.refreshStateAndUI()
                }
                src.setCancelHandler { [weak self] in
                    if let f = self?.workspaceDirFd, f >= 0 {
                        close(f)
                        self?.workspaceDirFd = -1
                    }
                }
                src.resume()
                workspaceSource = src
            }
        }

        if launchAgentsSource == nil && fm.fileExists(atPath: launchAgentsDir) {
            let fd = open(launchAgentsDir, O_EVTONLY)
            if fd >= 0 {
                launchAgentsFd = fd
                let src = DispatchSource.makeFileSystemObjectSource(
                    fileDescriptor: fd,
                    eventMask: [.write, .rename, .delete],
                    queue: .main
                )
                src.setEventHandler { [weak self] in
                    self?.refreshStateAndUI()
                }
                src.setCancelHandler { [weak self] in
                    if let f = self?.launchAgentsFd, f >= 0 {
                        close(f)
                        self?.launchAgentsFd = -1
                    }
                }
                src.resume()
                launchAgentsSource = src
            }
        }
    }

    private func updatePidWatcher(_ pid: Int32?) {
        guard let pid = pid, pid > 0, kill(pid, 0) == 0 else {
            if pidSource != nil {
                pidSource?.cancel()
                pidSource = nil
                watchedPid = -1
            }
            return
        }
        if watchedPid == pid && pidSource != nil { return }
        pidSource?.cancel()
        watchedPid = pid
        let src = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: .main)
        src.setEventHandler { [weak self] in
            self?.watchedPid = -1
            self?.pidSource = nil
            self?.refreshStateAndUI()
        }
        src.resume()
        pidSource = src
    }

    // MARK: - State Resolution

    private func readLivePid() -> Int32? {
        guard let raw = try? String(contentsOfFile: pidFilePath, encoding: .utf8) else { return nil }
        let cleaned = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let pid = Int32(cleaned), pid > 0, kill(pid, 0) == 0 else { return nil }
        return pid
    }

    private func readSnapshot() -> WorkerStateSnapshot? {
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: stateFilePath)) else { return nil }
        return try? JSONDecoder().decode(WorkerStateSnapshot.self, from: data)
    }

    private func refreshStateAndUI() {
        let livePid = readLivePid()
        let snap = readSnapshot()
        self.snapshot = snap
        updatePidWatcher(livePid)

        let nextPhase: ResolvedWorkerPhase
        if let pending = transitionInFlight {
            nextPhase = pending == "stopping" ? .draining : .starting
        } else if let pid = livePid, pid > 0 {
            let st = (snap?.status ?? "idle").lowercased()
            let isDraining = snap?.draining == true
            if isDraining || st == "draining" {
                nextPhase = .draining
            } else if st == "busy" {
                nextPhase = .busy
            } else if st == "starting" {
                nextPhase = .starting
            } else if st == "error" {
                nextPhase = .error
            } else if st == "stopping" {
                nextPhase = .stopping
            } else {
                nextPhase = .idle
            }
        } else {
            nextPhase = .offline
        }

        self.phase = nextPhase
        renderStatusItem()
    }

    private func renderStatusItem() {
        guard let button = statusItem.button else { return }

        let symbolName: String
        let accentColor: NSColor?
        let isTemplate: Bool
        let labelText: String
        let tip: String

        let wid = snapshot?.workerId ?? "ATAX Worker"
        let mode = snapshot?.eventMode ?? "realtime"
        let activeUrl = snapshot?.serverUrl ?? ""

        switch phase {
        case .idle:
            symbolName = "bolt.circle.fill"
            accentColor = NSColor.systemGreen
            isTemplate = false
            labelText = ""
            tip = "ATAX Worker Online (\(wid))\nMode: \(mode)\nServer: \(activeUrl)\nClick to Stop (Graceful)"
        case .busy:
            symbolName = "gearshape.2.fill"
            accentColor = NSColor.systemBlue
            isTemplate = false
            labelText = " Busy"
            let job = snapshot?.currentJobId ?? "job"
            tip = "ATAX Worker Running Job: \(job)\nClick to Drain & Stop after job finishes"
        case .starting:
            symbolName = "arrow.triangle.2.circlepath.circle.fill"
            accentColor = NSColor.systemOrange
            isTemplate = false
            labelText = " Starting…"
            tip = "Starting ATAX Worker…"
        case .draining, .stopping:
            symbolName = "hourglass.circle.fill"
            accentColor = NSColor.systemOrange
            isTemplate = false
            labelText = " Draining…"
            if let job = snapshot?.currentJobId {
                tip = "Draining active job (\(job)) before stopping cleanly…"
            } else {
                tip = "Stopping ATAX Worker cleanly…"
            }
        case .error:
            symbolName = "exclamationmark.triangle.fill"
            accentColor = NSColor.systemRed
            isTemplate = false
            labelText = " Err"
            tip = "ATAX Worker Error: \(snapshot?.lastError ?? "Check logs")"
        case .offline:
            symbolName = "bolt.slash.circle"
            accentColor = nil
            isTemplate = true
            labelText = ""
            tip = "ATAX Worker Offline\nClick to Start"
        }

        var image = NSImage(systemSymbolName: symbolName, accessibilityDescription: "ATAX Worker")
        if !isTemplate, let color = accentColor, let img = image {
            if #available(macOS 12.0, *) {
                let config = NSImage.SymbolConfiguration(paletteColors: [color])
                image = img.withSymbolConfiguration(config)
            }
        }
        image?.isTemplate = isTemplate
        button.image = image
        button.imagePosition = labelText.isEmpty ? .imageOnly : .imageLeading
        button.title = labelText
        button.toolTip = tip
    }

    // MARK: - Click Handling

    @objc private func handleStatusBarClick(_ sender: AnyObject?) {
        let event = NSApp.currentEvent
        let isRightClick = event?.type == .rightMouseUp
            || (event?.modifierFlags.contains(.control) ?? false)
            || (event?.modifierFlags.contains(.option) ?? false)

        if isRightClick || !leftClickToggles {
            showDropdownMenu()
        } else {
            toggleWorkerAction()
        }
    }

    private func showDropdownMenu() {
        rebuildMenu()
        statusItem.menu = menu
        statusItem.button?.performClick(nil)
    }

    func menuDidClose(_ menu: NSMenu) {
        statusItem.menu = nil
    }

    private func rebuildMenu() {
        refreshStateAndUI()
        menu.removeAllItems()

        let statusTitle: String
        switch phase {
        case .idle: statusTitle = "Status: Online · Idle"
        case .busy: statusTitle = "Status: Busy (\(snapshot?.currentJobId ?? "running"))"
        case .starting: statusTitle = "Status: Starting…"
        case .draining, .stopping: statusTitle = "Status: Draining before Stop…"
        case .error: statusTitle = "Status: Reconnecting / Error"
        case .offline: statusTitle = "Status: Offline"
        }

        let header = NSMenuItem(title: statusTitle, action: nil, keyEquivalent: "")
        header.isEnabled = false
        menu.addItem(header)

        if let wid = snapshot?.workerId, !wid.isEmpty {
            let widItem = NSMenuItem(title: "Worker: \(wid)", action: nil, keyEquivalent: "")
            widItem.isEnabled = false
            menu.addItem(widItem)
        }
        if let url = snapshot?.serverUrl, !url.isEmpty, phase != .offline {
            let cleanHost = url.replacingOccurrences(of: "https://", with: "")
            let urlItem = NSMenuItem(title: "Fleet: \(cleanHost) (\(snapshot?.eventMode ?? "sse"))", action: nil, keyEquivalent: "")
            urlItem.isEnabled = false
            menu.addItem(urlItem)
        }

        menu.addItem(NSMenuItem.separator())

        if phase == .offline {
            let startItem = NSMenuItem(title: "Start ATAX Worker", action: #selector(menuStartWorker), keyEquivalent: "s")
            startItem.target = self
            menu.addItem(startItem)
        } else {
            let stopTitle = phase == .draining ? "Draining Active Tasks…" : "Stop Worker (Graceful Drain)"
            let stopItem = NSMenuItem(title: stopTitle, action: #selector(menuStopWorker), keyEquivalent: "s")
            stopItem.target = self
            stopItem.isEnabled = (phase != .draining && transitionInFlight == nil)
            menu.addItem(stopItem)

            let forceItem = NSMenuItem(title: "Force Stop Immediately", action: #selector(menuForceStopWorker), keyEquivalent: "")
            forceItem.target = self
            menu.addItem(forceItem)

            let restartItem = NSMenuItem(title: "Restart Worker", action: #selector(menuRestartWorker), keyEquivalent: "r")
            restartItem.target = self
            menu.addItem(restartItem)
        }

        menu.addItem(NSMenuItem.separator())

        let logsItem = NSMenuItem(title: "Open Live Logs in Terminal", action: #selector(menuOpenLogs), keyEquivalent: "l")
        logsItem.target = self
        menu.addItem(logsItem)

        let revealLogItem = NSMenuItem(title: "Reveal Log File in Finder", action: #selector(menuRevealLogs), keyEquivalent: "")
        revealLogItem.target = self
        menu.addItem(revealLogItem)

        let repairItem = NSMenuItem(title: "Re-pair Device (Browser)", action: #selector(menuRePairDevice), keyEquivalent: "")
        repairItem.target = self
        menu.addItem(repairItem)

        menu.addItem(NSMenuItem.separator())

        let togglePref = NSMenuItem(
            title: "Left-Click Toggles Start / Stop (Right-Click Menu)",
            action: #selector(menuToggleClickMode),
            keyEquivalent: ""
        )
        togglePref.target = self
        togglePref.state = leftClickToggles ? .on : .off
        menu.addItem(togglePref)

        let quitItem = NSMenuItem(title: "Quit Menu Bar Controller", action: #selector(menuQuit), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)
    }

    // MARK: - Actions

    private func toggleWorkerAction() {
        refreshStateAndUI()
        if transitionInFlight != nil || phase == .draining || phase == .stopping {
            postNotification(
                title: "ATAX Worker",
                subtitle: "Finishing active job before stopping (Right-click for Force Stop)"
            )
            return
        }
        if phase == .offline {
            runWorkerCtl(command: "start")
        } else {
            runWorkerCtl(command: "stop")
        }
    }

    @objc private func menuStartWorker() { runWorkerCtl(command: "start") }
    @objc private func menuStopWorker() { runWorkerCtl(command: "stop") }
    @objc private func menuForceStopWorker() { runWorkerCtl(command: "stop", extraArgs: ["--force"]) }
    @objc private func menuRestartWorker() { runWorkerCtl(command: "restart") }

    @objc private func menuToggleClickMode() {
        leftClickToggles = !leftClickToggles
    }

    @objc private func menuOpenLogs() {
        let logCmd = "tail -n 60 -f \"\(outLogPath)\" \"\(errLogPath)\""
        let appleScript = "tell application \"Terminal\"\nactivate\ndo script \"\(logCmd.replacingOccurrences(of: "\"", with: "\\\""))\"\nend tell"
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        task.arguments = ["-e", appleScript]
        try? task.run()
    }

    @objc private func menuRevealLogs() {
        let target = FileManager.default.fileExists(atPath: outLogPath) ? outLogPath : workspaceDir
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: target)])
    }

    @objc private func menuRePairDevice() {
        let setupScript = "\(repoDir)/local-worker/setup.sh"
        let cmd = "\"\(setupScript)\" --no-pull --re-enroll"
        let appleScript = "tell application \"Terminal\"\nactivate\ndo script \"\(cmd.replacingOccurrences(of: "\"", with: "\\\""))\"\nend tell"
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        task.arguments = ["-e", appleScript]
        try? task.run()
    }

    @objc private func menuQuit() {
        NSApp.terminate(nil)
    }

    private func runWorkerCtl(command: String, extraArgs: [String] = []) {
        let fm = FileManager.default
        let isForce = extraArgs.contains("--force")
        if command == "start" {
            transitionInFlight = "starting"
            postNotification(title: "ATAX Worker", subtitle: "Starting local worker daemon…")
        } else if command == "stop" {
            transitionInFlight = "stopping"
            postNotification(
                title: "ATAX Worker",
                subtitle: isForce
                    ? "Force stopping local worker…"
                    : "Graceful stop: finishing active tasks cleanly…"
            )
        } else {
            transitionInFlight = "starting"
            postNotification(title: "ATAX Worker", subtitle: "Restarting local worker cleanly…")
        }
        refreshStateAndUI()

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            let home = fm.homeDirectoryForCurrentUser.path
            let process = Process()
            if fm.fileExists(atPath: self.workerCtlPath) {
                process.executableURL = URL(fileURLWithPath: "/bin/bash")
                process.arguments = [self.workerCtlPath, command] + extraArgs
            } else {
                process.executableURL = URL(fileURLWithPath: "/bin/launchctl")
                process.arguments = command == "start"
                    ? ["load", "-w", self.plistPath]
                    : ["unload", self.plistPath]
            }

            var env = ProcessInfo.processInfo.environment
            env["HOME"] = home
            env["ATAX_WORKSPACE_DIR"] = self.workspaceDir
            env["PATH"] = "/usr/local/opt/node@20/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:\(home)/.local/bin"
            process.environment = env

            let errPipe = Pipe()
            process.standardOutput = Pipe()
            process.standardError = errPipe

            var ok = false
            var errMsg = ""
            do {
                try process.run()
                process.waitUntilExit()
                ok = (process.terminationStatus == 0)
                if !ok {
                    let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
                    errMsg = String(data: errData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                }
            } catch {
                errMsg = error.localizedDescription
            }

            DispatchQueue.main.async {
                self.transitionInFlight = nil
                self.refreshStateAndUI()
                if ok {
                    switch command {
                    case "start":
                        self.postNotification(title: "ATAX Worker", subtitle: "Online · Listening via Realtime SSE")
                    case "stop":
                        self.postNotification(title: "ATAX Worker", subtitle: "Stopped cleanly and marked offline")
                    case "restart":
                        self.postNotification(title: "ATAX Worker", subtitle: "Restarted cleanly")
                    default:
                        break
                    }
                } else if !errMsg.isEmpty {
                    self.postNotification(title: "ATAX Worker Error", subtitle: String(errMsg.prefix(120)))
                }
            }
        }
    }

    private func postNotification(title: String, subtitle: String) {
        DispatchQueue.global(qos: .utility).async {
            let safeTitle = title.replacingOccurrences(of: "\"", with: "'")
            let safeBody = subtitle.replacingOccurrences(of: "\"", with: "'")
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
            p.arguments = ["-e", "display notification \"\(safeBody)\" with title \"\(safeTitle)\""]
            try? p.run()
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
