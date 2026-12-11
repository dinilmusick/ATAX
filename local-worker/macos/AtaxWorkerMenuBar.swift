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

struct HostedAppInstance: Decodable {
    let instanceId: String?
    let appId: String?
    let deployRevision: Int?
    let desiredState: String?
    let state: String?
    let pid: Int32?
    let restartCount: Int?
    let lastExitCode: Int?
    let lastError: String?
    let healthStatus: String?
    let appDir: String?
    let updatedAt: String?
}

struct HostedAppsSnapshot: Decodable {
    let workerId: String?
    let instances: [String: HostedAppInstance]?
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

    private let homeDir: String
    private let workspaceDir: String
    private let launchAgentsDir: String
    private let stateFilePath: String
    private let pidFilePath: String
    private let hostedAppsFilePath: String
    private let defaultDashboardUrl = "https://atax.todadjp.workers.dev"
    private let loginAgentLabel = "com.atax.remote.menubar"

    private var workspaceDirFd: Int32 = -1
    private var workspaceSource: DispatchSourceFileSystemObject?
    private var launchAgentsFd: Int32 = -1
    private var launchAgentsSource: DispatchSourceFileSystemObject?
    private var pidSource: DispatchSourceProcess?
    private var watchedPid: Int32 = -1

    private var phase: ResolvedWorkerPhase = .offline
    private var snapshot: WorkerStateSnapshot?
    private var hostedApps: [HostedAppInstance] = []
    private var transitionInFlight: String? = nil // "starting" | "stopping" | nil

    private let defaultsLeftClickToggleKey = "AtaxLeftClickTogglesWorker"

    override init() {
        let fm = FileManager.default
        let home = fm.homeDirectoryForCurrentUser.path
        let plistInfo = Bundle.main.infoDictionary ?? [:]

        self.homeDir = home
        self.workspaceDir = (plistInfo["AtaxWorkspaceDir"] as? String)
            ?? ProcessInfo.processInfo.environment["ATAX_WORKSPACE_DIR"]
            ?? "\(home)/atax-workspaces"
        self.launchAgentsDir = "\(home)/Library/LaunchAgents"
        self.stateFilePath = "\(self.workspaceDir)/.atax-worker-state.json"
        self.pidFilePath = "\(self.workspaceDir)/.atax-worker.pid"
        self.hostedAppsFilePath = "\(self.workspaceDir)/.atax-remote-apps.json"

        // Default to opening the rich menu on left-click so users can inspect active hosted apps immediately.
        UserDefaults.standard.register(defaults: [defaultsLeftClickToggleKey: false])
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

        // Automatically start the ATAX Remote daemon when the desktop app launches (e.g. via macOS Login Items).
        if phase == .offline && hasInstalledDaemon() {
            runWorkerCtl(command: "start")
        }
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

    // MARK: - Dynamic Path Resolution (supports ~/.atax-remote & legacy ~/ATAX)

    private func resolveWorkerCtlPath() -> String? {
        let fm = FileManager.default
        let plistInfo = Bundle.main.infoDictionary ?? [:]
        let configuredRepo = plistInfo["AtaxRepoDir"] as? String
        let candidates = [
            "\(homeDir)/.atax-remote/local-worker/worker-ctl.sh",
            configuredRepo.map { "\($0)/local-worker/worker-ctl.sh" },
            "\(homeDir)/Desktop/Projects/Javascript/ATAX/local-worker/worker-ctl.sh",
            "\(homeDir)/ATAX/local-worker/worker-ctl.sh",
        ].compactMap { $0 }

        return candidates.first(where: { fm.fileExists(atPath: $0) })
    }

    private func resolveSetupScriptPath() -> String? {
        let fm = FileManager.default
        let plistInfo = Bundle.main.infoDictionary ?? [:]
        let configuredRepo = plistInfo["AtaxRepoDir"] as? String
        let candidates = [
            "\(homeDir)/.atax-remote/local-worker/setup.sh",
            configuredRepo.map { "\($0)/local-worker/setup.sh" },
            "\(homeDir)/Desktop/Projects/Javascript/ATAX/local-worker/setup.sh",
            "\(homeDir)/ATAX/local-worker/setup.sh",
        ].compactMap { $0 }

        return candidates.first(where: { fm.fileExists(atPath: $0) })
    }

    private func resolveDaemonPlistPath() -> String? {
        let fm = FileManager.default
        let candidates = [
            "\(launchAgentsDir)/com.atax.remote.plist",
            "\(launchAgentsDir)/com.atax.local-worker.plist",
        ]
        return candidates.first(where: { fm.fileExists(atPath: $0) })
    }

    private func hasInstalledDaemon() -> Bool {
        return resolveDaemonPlistPath() != nil || resolveWorkerCtlPath() != nil
    }

    private func resolveLogPaths() -> (out: String, err: String) {
        let fm = FileManager.default
        let remoteOut = "\(homeDir)/Library/Logs/atax-remote.log"
        let remoteErr = "\(homeDir)/Library/Logs/atax-remote.err.log"
        if fm.fileExists(atPath: remoteOut) || fm.fileExists(atPath: "\(launchAgentsDir)/com.atax.remote.plist") {
            return (remoteOut, remoteErr)
        }
        return (
            "\(homeDir)/Library/Logs/atax-local-worker.log",
            "\(homeDir)/Library/Logs/atax-local-worker.err.log"
        )
    }

    private var activeServerBaseUrl: String {
        let raw = snapshot?.serverUrl?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !raw.isEmpty {
            return raw.hasSuffix("/") ? String(raw.dropLast()) : raw
        }
        return defaultDashboardUrl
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
        if let raw = try? String(contentsOfFile: pidFilePath, encoding: .utf8) {
            let cleaned = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if let pid = Int32(cleaned), pid > 0, kill(pid, 0) == 0 {
                return pid
            }
        }
        if let snapPid = readSnapshot()?.pid, snapPid > 0, kill(snapPid, 0) == 0 {
            return snapPid
        }
        return nil
    }

    private func readSnapshot() -> WorkerStateSnapshot? {
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: stateFilePath)) else { return nil }
        return try? JSONDecoder().decode(WorkerStateSnapshot.self, from: data)
    }

    private func readHostedApps() -> [HostedAppInstance] {
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: hostedAppsFilePath)),
              let decoded = try? JSONDecoder().decode(HostedAppsSnapshot.self, from: data),
              let map = decoded.instances else {
            return []
        }
        return map.values.sorted { lhs, rhs in
            let lRunning = (lhs.state?.lowercased() == "running")
            let rRunning = (rhs.state?.lowercased() == "running")
            if lRunning != rRunning { return lRunning }
            return (lhs.appId ?? lhs.instanceId ?? "") < (rhs.appId ?? rhs.instanceId ?? "")
        }
    }

    private func isAppRunning(_ app: HostedAppInstance) -> Bool {
        let state = (app.state ?? "").lowercased()
        if state != "running" { return false }
        if let pid = app.pid, pid > 0 {
            return kill(pid, 0) == 0
        }
        return true
    }

    private func refreshStateAndUI() {
        let livePid = readLivePid()
        let snap = readSnapshot()
        self.snapshot = snap
        self.hostedApps = readHostedApps()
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

    private func symbolImage(name: String, color: NSColor?, isTemplate: Bool = false) -> NSImage? {
        var image = NSImage(systemSymbolName: name, accessibilityDescription: "ATAX Remote")
        if !isTemplate, let tint = color, let img = image {
            if #available(macOS 12.0, *) {
                let config = NSImage.SymbolConfiguration(paletteColors: [tint])
                image = img.withSymbolConfiguration(config)
            }
        }
        image?.isTemplate = isTemplate
        return image
    }

    private func renderStatusItem() {
        guard let button = statusItem.button else { return }

        let symbolName: String
        let accentColor: NSColor?
        let isTemplate: Bool
        var labelText: String
        var tip: String

        let wid = snapshot?.workerId ?? "ATAX Remote"
        let mode = snapshot?.eventMode ?? "realtime"
        let activeUrl = activeServerBaseUrl
        let runningApps = hostedApps.filter { isAppRunning($0) }

        switch phase {
        case .idle:
            symbolName = "bolt.circle.fill"
            accentColor = NSColor.systemGreen
            isTemplate = false
            labelText = runningApps.isEmpty ? "" : " \(runningApps.count)"
            tip = "ATAX Remote Online (\(wid))\nMode: \(mode)\nServer: \(activeUrl)"
        case .busy:
            symbolName = "gearshape.2.fill"
            accentColor = NSColor.systemBlue
            isTemplate = false
            labelText = runningApps.isEmpty ? " Busy" : " \(runningApps.count) · Busy"
            let job = snapshot?.currentJobId ?? "job"
            tip = "ATAX Remote Running Job: \(job)"
        case .starting:
            symbolName = "arrow.triangle.2.circlepath.circle.fill"
            accentColor = NSColor.systemOrange
            isTemplate = false
            labelText = " Starting…"
            tip = "Starting ATAX Remote…"
        case .draining, .stopping:
            symbolName = "hourglass.circle.fill"
            accentColor = NSColor.systemOrange
            isTemplate = false
            labelText = " Draining…"
            if let job = snapshot?.currentJobId {
                tip = "Draining active job (\(job)) before stopping cleanly…"
            } else {
                tip = "Stopping ATAX Remote cleanly…"
            }
        case .error:
            symbolName = "exclamationmark.triangle.fill"
            accentColor = NSColor.systemRed
            isTemplate = false
            labelText = " Err"
            tip = "ATAX Remote Error: \(snapshot?.lastError ?? "Check logs")"
        case .offline:
            symbolName = "bolt.slash.circle"
            accentColor = nil
            isTemplate = true
            labelText = ""
            tip = "ATAX Remote Offline\nClick to view options or start"
        }

        if !runningApps.isEmpty {
            let names = runningApps.compactMap { $0.appId ?? $0.instanceId }.joined(separator: ", ")
            tip += "\nActive Apps (\(runningApps.count)): \(names)"
        }

        button.image = symbolImage(name: symbolName, color: accentColor, isTemplate: isTemplate)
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

    private func appSymbolForInstance(_ app: HostedAppInstance) -> NSImage? {
        let running = isAppRunning(app)
        let health = (app.healthStatus ?? "").lowercased()
        if running && (health == "healthy" || health.isEmpty) {
            return symbolImage(name: "checkmark.circle.fill", color: NSColor.systemGreen)
        } else if running && health == "starting" {
            return symbolImage(name: "clock.fill", color: NSColor.systemOrange)
        } else if running {
            return symbolImage(name: "exclamationmark.circle.fill", color: NSColor.systemRed)
        } else {
            return symbolImage(name: "pause.circle", color: NSColor.secondaryLabelColor)
        }
    }

    private func rebuildMenu() {
        refreshStateAndUI()
        menu.removeAllItems()

        let statusTitle: String
        switch phase {
        case .idle: statusTitle = "ATAX Remote · Online"
        case .busy: statusTitle = "ATAX Remote · Busy"
        case .starting: statusTitle = "ATAX Remote · Starting…"
        case .draining, .stopping: statusTitle = "ATAX Remote · Draining…"
        case .error: statusTitle = "ATAX Remote · Reconnecting"
        case .offline: statusTitle = "ATAX Remote · Offline"
        }

        let header = NSMenuItem(title: statusTitle, action: nil, keyEquivalent: "")
        header.isEnabled = false
        menu.addItem(header)

        if let wid = snapshot?.workerId, !wid.isEmpty {
            let widItem = NSMenuItem(title: "Machine: \(wid)", action: nil, keyEquivalent: "")
            widItem.isEnabled = false
            menu.addItem(widItem)
        }
        if phase != .offline {
            let cleanHost = activeServerBaseUrl.replacingOccurrences(of: "https://", with: "")
            let urlItem = NSMenuItem(title: "Server: \(cleanHost) (\(snapshot?.eventMode ?? "sse"))", action: nil, keyEquivalent: "")
            urlItem.isEnabled = false
            menu.addItem(urlItem)
        }

        // MARK: Active Hosted Apps Section
        menu.addItem(NSMenuItem.separator())
        let runningCount = hostedApps.filter { isAppRunning($0) }.count
        let appsHeader = NSMenuItem(
            title: hostedApps.isEmpty
                ? "Active Hosted Apps (0)"
                : "Active Hosted Apps (\(runningCount) running / \(hostedApps.count) total)",
            action: nil,
            keyEquivalent: ""
        )
        appsHeader.isEnabled = false
        menu.addItem(appsHeader)

        if hostedApps.isEmpty {
            let emptyItem = NSMenuItem(title: "No apps currently hosted on this Remote", action: nil, keyEquivalent: "")
            emptyItem.isEnabled = false
            menu.addItem(emptyItem)
        } else {
            for app in hostedApps {
                let appName = app.appId ?? app.instanceId ?? "app"
                let running = isAppRunning(app)
                let badge: String
                if running {
                    let health = (app.healthStatus ?? "running").lowercased()
                    badge = health.isEmpty ? "running" : health
                } else {
                    badge = (app.state ?? "stopped").lowercased()
                }

                let appItem = NSMenuItem(title: "\(appName)  ·  \(badge)", action: nil, keyEquivalent: "")
                appItem.image = appSymbolForInstance(app)

                let sub = NSMenu()
                let gatewayUrl = "\(activeServerBaseUrl)/api/remote/gateway/\(appName)/"

                let openUrlItem = NSMenuItem(title: "Open in Browser", action: #selector(menuOpenHostedAppUrl(_:)), keyEquivalent: "")
                openUrlItem.target = self
                openUrlItem.representedObject = gatewayUrl
                openUrlItem.image = symbolImage(name: "safari", color: NSColor.systemBlue)
                sub.addItem(openUrlItem)

                let copyUrlItem = NSMenuItem(title: "Copy Public Gateway URL", action: #selector(menuCopyText(_:)), keyEquivalent: "")
                copyUrlItem.target = self
                copyUrlItem.representedObject = gatewayUrl
                copyUrlItem.image = symbolImage(name: "doc.on.doc", color: NSColor.secondaryLabelColor)
                sub.addItem(copyUrlItem)

                if let dir = app.appDir, !dir.isEmpty, FileManager.default.fileExists(atPath: dir) {
                    let revealDirItem = NSMenuItem(title: "Reveal App Folder in Finder", action: #selector(menuRevealPath(_:)), keyEquivalent: "")
                    revealDirItem.target = self
                    revealDirItem.representedObject = dir
                    revealDirItem.image = symbolImage(name: "folder", color: NSColor.secondaryLabelColor)
                    sub.addItem(revealDirItem)
                }

                sub.addItem(NSMenuItem.separator())
                let revText = app.deployRevision.map { "v\($0)" } ?? "—"
                let pidText = app.pid.map { "\($0)" } ?? "—"
                let restartsText = app.restartCount.map { "\($0)" } ?? "0"
                let metaItem = NSMenuItem(title: "Rev \(revText) · PID \(pidText) · Restarts \(restartsText)", action: nil, keyEquivalent: "")
                metaItem.isEnabled = false
                sub.addItem(metaItem)

                if let err = app.lastError, !err.isEmpty {
                    let errItem = NSMenuItem(title: "Last Error: \(String(err.prefix(64)))", action: nil, keyEquivalent: "")
                    errItem.isEnabled = false
                    sub.addItem(errItem)
                }

                appItem.submenu = sub
                menu.addItem(appItem)
            }
        }

        // MARK: Daemon Controls
        menu.addItem(NSMenuItem.separator())

        let dashItem = NSMenuItem(title: "Open ATAX Dashboard", action: #selector(menuOpenDashboard), keyEquivalent: "d")
        dashItem.target = self
        dashItem.image = symbolImage(name: "globe", color: NSColor.systemBlue)
        menu.addItem(dashItem)

        if !hasInstalledDaemon() {
            let setupItem = NSMenuItem(title: "Setup & Pair This Mac…", action: #selector(menuRePairDevice), keyEquivalent: "s")
            setupItem.target = self
            menu.addItem(setupItem)
        } else if phase == .offline {
            let startItem = NSMenuItem(title: "Start ATAX Remote", action: #selector(menuStartWorker), keyEquivalent: "s")
            startItem.target = self
            menu.addItem(startItem)
        } else {
            let stopTitle = phase == .draining ? "Draining Active Tasks…" : "Stop Remote (Graceful Drain)"
            let stopItem = NSMenuItem(title: stopTitle, action: #selector(menuStopWorker), keyEquivalent: "s")
            stopItem.target = self
            stopItem.isEnabled = (phase != .draining && transitionInFlight == nil)
            menu.addItem(stopItem)

            let forceItem = NSMenuItem(title: "Force Stop Immediately", action: #selector(menuForceStopWorker), keyEquivalent: "")
            forceItem.target = self
            menu.addItem(forceItem)

            let restartItem = NSMenuItem(title: "Restart ATAX Remote", action: #selector(menuRestartWorker), keyEquivalent: "r")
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

        let startAtLoginItem = NSMenuItem(
            title: "Start ATAX Remote at Login",
            action: #selector(menuToggleStartAtLogin),
            keyEquivalent: ""
        )
        startAtLoginItem.target = self
        startAtLoginItem.state = isLoginAgentEnabled() ? .on : .off
        menu.addItem(startAtLoginItem)

        let togglePref = NSMenuItem(
            title: "Left-Click Toggles Start / Stop",
            action: #selector(menuToggleClickMode),
            keyEquivalent: ""
        )
        togglePref.target = self
        togglePref.state = leftClickToggles ? .on : .off
        menu.addItem(togglePref)

        let quitItem = NSMenuItem(title: "Quit ATAX Remote Menu Bar", action: #selector(menuQuit), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)
    }

    // MARK: - Actions

    private func toggleWorkerAction() {
        refreshStateAndUI()
        if transitionInFlight != nil || phase == .draining || phase == .stopping {
            postNotification(
                title: "ATAX Remote",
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

    @objc private func menuOpenDashboard() {
        if let url = URL(string: activeServerBaseUrl) {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func menuOpenHostedAppUrl(_ sender: NSMenuItem) {
        guard let urlStr = sender.representedObject as? String, let url = URL(string: urlStr) else { return }
        NSWorkspace.shared.open(url)
    }

    @objc private func menuCopyText(_ sender: NSMenuItem) {
        guard let text = sender.representedObject as? String else { return }
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(text, forType: .string)
        postNotification(title: "ATAX Remote", subtitle: "Copied public URL to clipboard")
    }

    @objc private func menuRevealPath(_ sender: NSMenuItem) {
        guard let path = sender.representedObject as? String else { return }
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
    }

    @objc private func menuStartWorker() { runWorkerCtl(command: "start") }
    @objc private func menuStopWorker() { runWorkerCtl(command: "stop") }
    @objc private func menuForceStopWorker() { runWorkerCtl(command: "stop", extraArgs: ["--force"]) }
    @objc private func menuRestartWorker() { runWorkerCtl(command: "restart") }

    @objc private func menuToggleClickMode() {
        leftClickToggles = !leftClickToggles
    }

    private func loginAgentPlistPath() -> String {
        return "\(launchAgentsDir)/\(loginAgentLabel).plist"
    }

    private func isLoginAgentEnabled() -> Bool {
        let fm = FileManager.default
        return fm.fileExists(atPath: loginAgentPlistPath())
            || fm.fileExists(atPath: "\(launchAgentsDir)/com.atax.local-worker.menubar.plist")
    }

    @objc private func menuToggleStartAtLogin() {
        let fm = FileManager.default
        let plist = loginAgentPlistPath()
        let legacyPlist = "\(launchAgentsDir)/com.atax.local-worker.menubar.plist"

        if isLoginAgentEnabled() {
            for p in [plist, legacyPlist] where fm.fileExists(atPath: p) {
                let proc = Process()
                proc.executableURL = URL(fileURLWithPath: "/bin/launchctl")
                proc.arguments = ["unload", p]
                try? proc.run()
                proc.waitUntilExit()
                try? fm.removeItem(atPath: p)
            }
            postNotification(title: "ATAX Remote", subtitle: "Disabled automatic start at login")
            return
        }

        guard let execPath = Bundle.main.executablePath else { return }
        try? fm.createDirectory(atPath: launchAgentsDir, withIntermediateDirectories: true)
        let content = """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
        <plist version="1.0">
        <dict>
          <key>Label</key>
          <string>\(loginAgentLabel)</string>
          <key>ProgramArguments</key>
          <array>
            <string>\(execPath)</string>
          </array>
          <key>RunAtLoad</key>
          <true/>
          <key>KeepAlive</key>
          <false/>
        </dict>
        </plist>
        """
        try? content.write(toFile: plist, atomically: true, encoding: .utf8)
        postNotification(title: "ATAX Remote", subtitle: "Enabled automatic start at login")
    }

    @objc private func menuOpenLogs() {
        let logs = resolveLogPaths()
        let logCmd = "tail -n 60 -f \"\(logs.out)\" \"\(logs.err)\""
        let appleScript = "tell application \"Terminal\"\nactivate\ndo script \"\(logCmd.replacingOccurrences(of: "\"", with: "\\\""))\"\nend tell"
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        task.arguments = ["-e", appleScript]
        try? task.run()
    }

    @objc private func menuRevealLogs() {
        let logs = resolveLogPaths()
        let target = FileManager.default.fileExists(atPath: logs.out) ? logs.out : workspaceDir
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: target)])
    }

    @objc private func menuRePairDevice() {
        let cmd: String
        if let setupScript = resolveSetupScriptPath() {
            cmd = "\"\(setupScript)\" --no-pull --re-enroll"
        } else {
            cmd = "curl -fsSL https://github.com/dinilsdesktopapps/atax-remote-apps/releases/latest/download/install-atax-remote.sh | bash"
        }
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
            postNotification(title: "ATAX Remote", subtitle: "Starting ATAX Remote daemon…")
        } else if command == "stop" {
            transitionInFlight = "stopping"
            postNotification(
                title: "ATAX Remote",
                subtitle: isForce
                    ? "Force stopping ATAX Remote…"
                    : "Graceful stop: finishing active tasks cleanly…"
            )
        } else {
            transitionInFlight = "starting"
            postNotification(title: "ATAX Remote", subtitle: "Restarting ATAX Remote cleanly…")
        }
        refreshStateAndUI()

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            let home = self.homeDir
            let process = Process()
            let ctlPath = self.resolveWorkerCtlPath()
            let plistPath = self.resolveDaemonPlistPath()

            if let plist = plistPath, ctlPath == nil || plist.hasSuffix("com.atax.remote.plist") {
                let uid = getuid()
                let label = plist.hasSuffix("com.atax.remote.plist") ? "com.atax.remote" : "com.atax.local-worker"
                process.executableURL = URL(fileURLWithPath: "/bin/bash")
                if command == "start" {
                    process.arguments = ["-c", "launchctl bootstrap gui/\(uid) \"\(plist)\" 2>/dev/null || launchctl load -w \"\(plist)\" 2>/dev/null || true; launchctl kickstart -k gui/\(uid)/\(label) 2>/dev/null || true"]
                } else if command == "restart" {
                    process.arguments = ["-c", "launchctl kickstart -k gui/\(uid)/\(label) 2>/dev/null || (launchctl unload \"\(plist)\" 2>/dev/null || true; launchctl load -w \"\(plist)\")"]
                } else {
                    process.arguments = ["-c", "launchctl bootout gui/\(uid)/\(label) 2>/dev/null || launchctl unload \"\(plist)\" 2>/dev/null || true"]
                }
            } else if let ctl = ctlPath, fm.fileExists(atPath: ctl) {
                process.executableURL = URL(fileURLWithPath: "/bin/bash")
                process.arguments = [ctl, command] + extraArgs
            } else if let plist = plistPath {
                process.executableURL = URL(fileURLWithPath: "/bin/launchctl")
                process.arguments = command == "start"
                    ? ["load", "-w", plist]
                    : ["unload", plist]
            } else {
                DispatchQueue.main.async {
                    self.transitionInFlight = nil
                    self.refreshStateAndUI()
                    self.postNotification(title: "ATAX Remote", subtitle: "Daemon not installed yet — click Setup & Pair This Mac")
                }
                return
            }

            var env = ProcessInfo.processInfo.environment
            env["HOME"] = home
            env["ATAX_WORKSPACE_DIR"] = self.workspaceDir
            env["PATH"] = "\(home)/.atax-remote/runtimes/node24/bin:/usr/local/opt/node@20/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:\(home)/.local/bin"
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
                        self.postNotification(title: "ATAX Remote", subtitle: "Online · Listening for ATAX tasks & apps")
                    case "stop":
                        self.postNotification(title: "ATAX Remote", subtitle: "Stopped cleanly and marked offline")
                    case "restart":
                        self.postNotification(title: "ATAX Remote", subtitle: "Restarted cleanly")
                    default:
                        break
                    }
                } else if !errMsg.isEmpty {
                    self.postNotification(title: "ATAX Remote Error", subtitle: String(errMsg.prefix(120)))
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
