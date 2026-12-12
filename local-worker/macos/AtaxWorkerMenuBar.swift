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
    let port: Int?
    let healthPath: String?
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


struct RemoteMessageItem: Decodable {
    let id: String
    let workerId: String?
    let senderType: String
    let senderLabel: String?
    let body: String
    let createdAt: String?
    let expiresAt: String?
}

struct RemoteMessagesSnapshot: Decodable {
    let workerId: String?
    let retentionDays: Int?
    let updatedAt: String?
    let messages: [RemoteMessageItem]?
}

struct RemoteMessagesApiResponse: Decodable {
    let ok: Bool?
    let messages: [RemoteMessageItem]?
}

struct RemoteMessagePostResponse: Decodable {
    let ok: Bool?
    let message: RemoteMessageItem?
    let error: String?
}

private final class KeyableMessageBoardWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate, NSWindowDelegate {
    private var statusItem: NSStatusItem!
    private var menu = NSMenu()

    private let homeDir: String
    private let workspaceDir: String
    private let launchAgentsDir: String
    private let stateFilePath: String
    private let pidFilePath: String
    private let hostedAppsFilePath: String
    private let messagesFilePath: String
    private let defaultDashboardUrl = "https://atax.todadjp.workers.dev"
    private let loginAgentLabel = "com.atax.remote.menubar"

    private var workspaceDirFd: Int32 = -1
    private var workspaceSource: DispatchSourceFileSystemObject?
    private var launchAgentsFd: Int32 = -1
    private var launchAgentsSource: DispatchSourceFileSystemObject?
    private var pidSource: DispatchSourceProcess?
    private var watchedPid: Int32 = -1
    private var refreshTimer: Timer?

    private var phase: ResolvedWorkerPhase = .offline
    private var snapshot: WorkerStateSnapshot?
    private var hostedApps: [HostedAppInstance] = []
    private var remoteMessages: [RemoteMessageItem] = []
    private var lastSeenMessageId: String? = nil
    private var messageBoardWindow: NSWindow? = nil
    private var messageBoardTextView: NSTextView? = nil
    private var messageBoardInput: NSTextField? = nil
    private var messageBoardStatusLabel: NSTextField? = nil
    private var transitionInFlight: String? = nil // "starting" | "stopping" | nil

    override init() {
        let fm = FileManager.default
        let home = fm.homeDirectoryForCurrentUser.path
        let plistInfo = Bundle.main.infoDictionary ?? [:]
        let agentsDir = "\(home)/Library/LaunchAgents"

        self.homeDir = home
        self.launchAgentsDir = agentsDir
        self.workspaceDir = Self.resolveWorkspaceDir(home: home, agentsDir: agentsDir, plistInfo: plistInfo)
        self.stateFilePath = Self.resolvePlistEnvValue(key: "ATAX_STATE_FILE", agentsDir: agentsDir) ?? "\(self.workspaceDir)/.atax-remote-state.json"
        self.pidFilePath = Self.resolvePlistEnvValue(key: "ATAX_PID_FILE", agentsDir: agentsDir) ?? "\(self.workspaceDir)/.atax-remote.pid"
        self.hostedAppsFilePath = "\(self.workspaceDir)/.atax-remote-apps.json"
        self.messagesFilePath = Self.resolvePlistEnvValue(key: "ATAX_MESSAGES_FILE", agentsDir: agentsDir) ?? "\(self.workspaceDir)/.atax-remote-messages.json"

        super.init()
    }

    private static func resolvePlistEnvValue(key: String, agentsDir: String) -> String? {
        let daemonPlists = [
            "\(agentsDir)/com.atax.remote.plist",
            "\(agentsDir)/com.atax.local-worker.plist",
        ]
        for path in daemonPlists {
            if let dict = NSDictionary(contentsOfFile: path) as? [String: Any],
               let envVars = dict["EnvironmentVariables"] as? [String: Any],
               let value = envVars[key] as? String,
               !value.isEmpty {
                return value
            }
        }
        return nil
    }

    private static func resolveWorkspaceDir(
        home: String,
        agentsDir: String,
        plistInfo: [String: Any]
    ) -> String {
        if let fromInfo = plistInfo["AtaxWorkspaceDir"] as? String, !fromInfo.isEmpty {
            return fromInfo
        }
        if let fromEnv = ProcessInfo.processInfo.environment["ATAX_WORKSPACE_DIR"], !fromEnv.isEmpty {
            return fromEnv
        }
        // Check installed daemon LaunchAgent plist for custom ATAX_WORKSPACE_DIR
        let daemonPlists = [
            "\(agentsDir)/com.atax.remote.plist",
            "\(agentsDir)/com.atax.local-worker.plist",
        ]
        for path in daemonPlists {
            if let dict = NSDictionary(contentsOfFile: path) as? [String: Any],
               let envVars = dict["EnvironmentVariables"] as? [String: Any],
               let ws = envVars["ATAX_WORKSPACE_DIR"] as? String,
               !ws.isEmpty {
                return ws
            }
        }
        return "\(home)/atax-workspaces"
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

        // Safety timer ensures icon stays accurate even if a file rename event is missed.
        refreshTimer = Timer.scheduledTimer(withTimeInterval: 5.0, repeats: true) { [weak self] _ in
            self?.refreshStateAndUI()
        }

        // Automatically start the ATAX Remote daemon when the desktop app launches (e.g. via Login Items).
        if phase == .offline && hasInstalledDaemon() {
            runWorkerCtl(command: "start")
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        refreshStateAndUI()
        showDropdownMenu()
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        refreshTimer?.invalidate()
        refreshTimer = nil
        workspaceSource?.cancel()
        launchAgentsSource?.cancel()
        pidSource?.cancel()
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

    // MARK: - Kernel File & Process Watchers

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

    private func findRunningDaemonPidViaPgrep() -> Int32? {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/pgrep")
        proc.arguments = ["-f", "atax-local-worker\\.mjs"]
        let outPipe = Pipe()
        proc.standardOutput = outPipe
        proc.standardError = Pipe()
        do {
            try proc.run()
            proc.waitUntilExit()
            guard proc.terminationStatus == 0 else { return nil }
            let data = outPipe.fileHandleForReading.readDataToEndOfFile()
            guard let text = String(data: data, encoding: .utf8) else { return nil }
            for line in text.split(separator: "\n") {
                if let pid = Int32(line.trimmingCharacters(in: .whitespacesAndNewlines)),
                   pid > 0,
                   pid != getpid(),
                   kill(pid, 0) == 0 {
                    return pid
                }
            }
        } catch {
            return nil
        }
        return nil
    }

    private func stateFileCandidates() -> [String] {
        var candidates: [String] = []
        if let fromPlist = Self.resolvePlistEnvValue(key: "ATAX_STATE_FILE", agentsDir: launchAgentsDir) {
            candidates.append(fromPlist)
        }
        for path in [
            stateFilePath,
            "\(workspaceDir)/.atax-remote-state.json",
            "\(workspaceDir)/.atax-worker-state.json",
        ] {
            if !candidates.contains(path) {
                candidates.append(path)
            }
        }
        return candidates
    }

    private func pidFileCandidates() -> [String] {
        var candidates: [String] = []
        if let fromPlist = Self.resolvePlistEnvValue(key: "ATAX_PID_FILE", agentsDir: launchAgentsDir) {
            candidates.append(fromPlist)
        }
        for path in [
            pidFilePath,
            "\(workspaceDir)/.atax-remote.pid",
            "\(workspaceDir)/.atax-worker.pid",
        ] {
            if !candidates.contains(path) {
                candidates.append(path)
            }
        }
        return candidates
    }

    private func readLivePid(snapshot: WorkerStateSnapshot?) -> Int32? {
        for path in pidFileCandidates() {
            if let raw = try? String(contentsOfFile: path, encoding: .utf8) {
                let cleaned = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                if let pid = Int32(cleaned), pid > 0, kill(pid, 0) == 0 {
                    return pid
                }
            }
        }
        if let snapPid = snapshot?.pid, snapPid > 0, kill(snapPid, 0) == 0 {
            return snapPid
        }
        // Fallback: detect live daemon process directly even if PID/state files moved or lagged.
        return findRunningDaemonPidViaPgrep()
    }

    private func readSnapshot(preferredPid: Int32? = nil) -> WorkerStateSnapshot? {
        var decodedSnapshots: [WorkerStateSnapshot] = []
        for path in stateFileCandidates() {
            if let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
               let snap = try? JSONDecoder().decode(WorkerStateSnapshot.self, from: data) {
                decodedSnapshots.append(snap)
            }
        }
        if let targetPid = preferredPid,
           let exact = decodedSnapshots.first(where: { $0.pid == targetPid }) {
            return exact
        }
        if let alive = decodedSnapshots.first(where: { snap in
            if let pid = snap.pid, pid > 0 {
                return kill(pid, 0) == 0
            }
            return false
        }) {
            return alive
        }
        return decodedSnapshots.first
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

    private func readRemoteMessages() -> [RemoteMessageItem] {
        guard let data = FileManager.default.contents(atPath: messagesFilePath) else { return remoteMessages }
        if let decoded = try? JSONDecoder().decode(RemoteMessagesSnapshot.self, from: data),
           let list = decoded.messages {
            return list
        }
        return remoteMessages
    }

    private func unreadMessageCount() -> Int {
        let incoming = remoteMessages.filter { $0.senderType != "device_user" }
        guard let lastSeen = lastSeenMessageId else { return incoming.count }
        if let idx = remoteMessages.lastIndex(where: { $0.id == lastSeen }) {
            return remoteMessages.suffix(from: idx + 1).filter { $0.senderType != "device_user" }.count
        }
        return incoming.count
    }

    private func resolveWorkerAuthToken() -> String? {
        if let envToken = Self.resolvePlistEnvValue(key: "ATAX_LOCAL_WORKER_TOKEN", agentsDir: launchAgentsDir), !envToken.isEmpty {
            return envToken
        }
        let tokenPath = Self.resolvePlistEnvValue(key: "ATAX_TOKEN_FILE", agentsDir: launchAgentsDir) ?? "\(homeDir)/.atax-worker-token"
        if let raw = try? String(contentsOfFile: tokenPath, encoding: .utf8) {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { return trimmed }
        }
        return nil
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
        let initialSnap = readSnapshot(preferredPid: nil)
        let livePid = readLivePid(snapshot: initialSnap)
        let snap = readSnapshot(preferredPid: livePid) ?? initialSnap
        self.snapshot = snap
        self.hostedApps = readHostedApps()
        self.remoteMessages = readRemoteMessages()
        if messageBoardWindow?.isVisible == true {
            renderMessageBoardContents()
        }
        updatePidWatcher(livePid)

        let nextPhase: ResolvedWorkerPhase
        if let pending = transitionInFlight {
            nextPhase = pending == "stopping" ? .draining : .starting
        } else if let pid = livePid, pid > 0 {
            let snapshotMatchesLivePid = (snap?.pid == nil || snap?.pid == pid)
            if snapshotMatchesLivePid {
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
                // Ignore stale snapshots belonging to a dead PID so a live daemon never appears stuck in Stopping.
                nextPhase = .idle
            }
        } else {
            nextPhase = .offline
        }

        self.phase = nextPhase
        renderStatusItem()
    }

    // MARK: - Crisp SF Symbol Rendering (macOS 12+ compatible)

    private func renderedSymbolImage(
        name: String,
        color: NSColor?,
        pointSize: CGFloat = 15,
        weight: NSFont.Weight = .semibold,
        canvasSize: CGFloat = 18,
        isTemplate: Bool = false
    ) -> NSImage? {
        guard let base = NSImage(systemSymbolName: name, accessibilityDescription: "ATAX Remote") else {
            return nil
        }
        let sizeConfig = NSImage.SymbolConfiguration(pointSize: pointSize, weight: weight)
        let configured = base.withSymbolConfiguration(sizeConfig) ?? base

        if isTemplate || color == nil {
            configured.isTemplate = true
            return configured
        }

        let tint = color!
        let targetSize = NSSize(width: canvasSize, height: canvasSize)
        // Render into a concrete non-template image so macOS 12 Monterey menu bar
        // preserves vivid status colors instead of desaturating them.
        let image = NSImage(size: targetSize, flipped: false) { rect in
            var tinted = configured
            if #available(macOS 12.0, *) {
                let palette = NSImage.SymbolConfiguration(paletteColors: [tint])
                tinted = configured.withSymbolConfiguration(palette) ?? configured
            }
            let symSize = tinted.size
            let drawRect = NSRect(
                x: (rect.width - symSize.width) / 2.0,
                y: (rect.height - symSize.height) / 2.0,
                width: symSize.width,
                height: symSize.height
            )
            tinted.draw(in: drawRect, from: .zero, operation: .sourceOver, fraction: 1.0)
            return true
        }
        image.isTemplate = false
        return image
    }

    private func menuIcon(_ name: String, color: NSColor? = nil) -> NSImage? {
        return renderedSymbolImage(
            name: name,
            color: color,
            pointSize: 13,
            weight: .medium,
            canvasSize: 16,
            isTemplate: color == nil
        )
    }

    private func renderStatusItem() {
        guard let button = statusItem.button else { return }

        let symbolName: String
        let accentColor: NSColor?
        let isTemplate: Bool
        let labelText: String
        var tip: String

        let wid = snapshot?.workerId ?? "ATAX Remote"
        let activeUrl = activeServerBaseUrl
        let runningApps = hostedApps.filter { isAppRunning($0) }

        switch phase {
        case .idle:
            symbolName = "bolt.circle.fill"
            accentColor = NSColor.systemGreen
            isTemplate = false
            labelText = runningApps.isEmpty ? "" : " \(runningApps.count)"
            tip = "ATAX Remote · Online (\(wid))\n\(activeUrl)"
        case .busy:
            symbolName = "gearshape.2.fill"
            accentColor = NSColor.systemBlue
            isTemplate = false
            labelText = runningApps.isEmpty ? "" : " \(runningApps.count)"
            tip = "ATAX Remote · Busy (\(snapshot?.currentJobId ?? "task"))"
        case .starting:
            symbolName = "arrow.triangle.2.circlepath.circle.fill"
            accentColor = NSColor.systemOrange
            isTemplate = false
            labelText = ""
            tip = transitionInFlight == "restarting" ? "ATAX Remote · Restarting…" : "ATAX Remote · Starting…"
        case .draining, .stopping:
            symbolName = "hourglass.circle.fill"
            accentColor = NSColor.systemOrange
            isTemplate = false
            labelText = ""
            tip = "ATAX Remote · Stopping…"
        case .error:
            symbolName = "exclamationmark.triangle.fill"
            accentColor = NSColor.systemRed
            isTemplate = false
            labelText = ""
            tip = "ATAX Remote · Error: \(snapshot?.lastError ?? "Check logs")"
        case .offline:
            symbolName = "bolt.slash.circle"
            accentColor = nil
            isTemplate = true
            labelText = ""
            tip = "ATAX Remote · Offline"
        }

        if !runningApps.isEmpty {
            let names = runningApps.compactMap { $0.appId ?? $0.instanceId }.joined(separator: ", ")
            tip += "\nApps: \(names)"
        }

        button.image = renderedSymbolImage(
            name: symbolName,
            color: accentColor,
            pointSize: 15,
            weight: .semibold,
            canvasSize: 18,
            isTemplate: isTemplate
        )
        button.imagePosition = labelText.isEmpty ? .imageOnly : .imageLeading
        button.title = labelText
        button.toolTip = tip
    }

    // MARK: - Click Handling (Left or Right click opens clean menu)

    @objc private func handleStatusBarClick(_ sender: AnyObject?) {
        showDropdownMenu()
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
            return menuIcon("checkmark.circle.fill", color: NSColor.systemGreen)
        } else if running && health == "starting" {
            return menuIcon("clock.fill", color: NSColor.systemOrange)
        } else if running {
            return menuIcon("exclamationmark.circle.fill", color: NSColor.systemRed)
        } else {
            return menuIcon("pause.circle", color: NSColor.secondaryLabelColor)
        }
    }

    private func rebuildMenu() {
        refreshStateAndUI()
        menu.removeAllItems()

        // 1. Compact Status Header
        let statusTitle: String
        let statusIcon: NSImage?
        switch phase {
        case .idle:
            statusTitle = "Online"
            statusIcon = menuIcon("bolt.circle.fill", color: NSColor.systemGreen)
        case .busy:
            statusTitle = "Busy"
            statusIcon = menuIcon("gearshape.2.fill", color: NSColor.systemBlue)
        case .starting:
            statusTitle = transitionInFlight == "restarting" ? "Restarting…" : "Starting…"
            statusIcon = menuIcon("arrow.triangle.2.circlepath.circle.fill", color: NSColor.systemOrange)
        case .draining, .stopping:
            statusTitle = "Stopping…"
            statusIcon = menuIcon("hourglass.circle.fill", color: NSColor.systemOrange)
        case .error:
            statusTitle = "Reconnecting"
            statusIcon = menuIcon("exclamationmark.triangle.fill", color: NSColor.systemRed)
        case .offline:
            statusTitle = "Offline"
            statusIcon = menuIcon("bolt.slash.circle", color: NSColor.secondaryLabelColor)
        }

        let header = NSMenuItem(title: statusTitle, action: nil, keyEquivalent: "")
        header.image = statusIcon
        header.isEnabled = false
        menu.addItem(header)

        // 2. Hosted Apps (only shown when present)
        if !hostedApps.isEmpty {
            menu.addItem(NSMenuItem.separator())
            for app in hostedApps {
                let appName = app.appId ?? app.instanceId ?? "app"
                let appItem = NSMenuItem(title: appName, action: nil, keyEquivalent: "")
                appItem.image = appSymbolForInstance(app)

                let sub = NSMenu()
                let gatewayUrl = "\(activeServerBaseUrl)/api/remote/gateway/\(appName)/"

                if let port = app.port, port > 0 {
                    let localUrl = "http://127.0.0.1:\(port)/"
                    let openLocalItem = NSMenuItem(title: "Open Local", action: #selector(menuOpenHostedAppUrl(_:)), keyEquivalent: "")
                    openLocalItem.target = self
                    openLocalItem.representedObject = localUrl
                    openLocalItem.image = menuIcon("macwindow", color: NSColor.systemGreen)
                    sub.addItem(openLocalItem)
                }

                let openGatewayItem = NSMenuItem(title: "Open Gateway", action: #selector(menuOpenHostedAppUrl(_:)), keyEquivalent: "")
                openGatewayItem.target = self
                openGatewayItem.representedObject = gatewayUrl
                openGatewayItem.image = menuIcon("safari", color: NSColor.systemBlue)
                sub.addItem(openGatewayItem)

                let copyUrlItem = NSMenuItem(title: "Copy URL", action: #selector(menuCopyText(_:)), keyEquivalent: "")
                copyUrlItem.target = self
                copyUrlItem.representedObject = gatewayUrl
                copyUrlItem.image = menuIcon("doc.on.doc")
                sub.addItem(copyUrlItem)

                appItem.submenu = sub
                menu.addItem(appItem)
            }
        }

        // 3. Daemon Controls (concise & state-aware)
        menu.addItem(NSMenuItem.separator())

        if !hasInstalledDaemon() {
            let setupItem = NSMenuItem(title: "Setup", action: #selector(menuRePairDevice), keyEquivalent: "s")
            setupItem.target = self
            setupItem.image = menuIcon("wrench.and.screwdriver", color: NSColor.systemBlue)
            menu.addItem(setupItem)
        } else if phase == .offline {
            let startItem = NSMenuItem(title: "Start", action: #selector(menuStartWorker), keyEquivalent: "s")
            startItem.target = self
            startItem.image = menuIcon("play.fill", color: NSColor.systemGreen)
            menu.addItem(startItem)
        } else {
            let restartItem = NSMenuItem(title: "Restart", action: #selector(menuRestartWorker), keyEquivalent: "r")
            restartItem.target = self
            restartItem.image = menuIcon("arrow.clockwise", color: NSColor.systemBlue)
            menu.addItem(restartItem)

            let stopTitle = phase == .draining ? "Stopping…" : "Stop"
            let stopItem = NSMenuItem(title: stopTitle, action: #selector(menuStopWorker), keyEquivalent: "s")
            stopItem.target = self
            stopItem.image = menuIcon("stop.fill", color: NSColor.systemRed)
            stopItem.isEnabled = (phase != .draining && transitionInFlight == nil)
            menu.addItem(stopItem)
        }

        // 4. Essential Utilities
        menu.addItem(NSMenuItem.separator())

        let unread = unreadMessageCount()
        let boardTitle = unread > 0 ? "Message Board (\(unread) new)" : "Message Board"
        let boardItem = NSMenuItem(title: boardTitle, action: #selector(menuOpenMessageBoard), keyEquivalent: "m")
        boardItem.target = self
        boardItem.image = menuIcon("bubble.left.and.bubble.right", color: unread > 0 ? NSColor.systemOrange : NSColor.systemBlue)
        menu.addItem(boardItem)

        let dashItem = NSMenuItem(title: "Dashboard", action: #selector(menuOpenDashboard), keyEquivalent: "d")
        dashItem.target = self
        dashItem.image = menuIcon("globe", color: NSColor.systemBlue)
        menu.addItem(dashItem)

        let logsItem = NSMenuItem(title: "Logs", action: #selector(menuOpenLogs), keyEquivalent: "l")
        logsItem.target = self
        logsItem.image = menuIcon("terminal")
        menu.addItem(logsItem)

        let loginItem = NSMenuItem(title: "Start at Login", action: #selector(menuToggleStartAtLogin), keyEquivalent: "")
        loginItem.target = self
        loginItem.image = menuIcon("power")
        loginItem.state = isLoginAgentEnabled() ? .on : .off
        menu.addItem(loginItem)

        menu.addItem(NSMenuItem.separator())

        let quitItem = NSMenuItem(title: "Quit", action: #selector(menuQuit), keyEquivalent: "q")
        quitItem.target = self
        quitItem.image = menuIcon("xmark.circle")
        menu.addItem(quitItem)
    }

    // MARK: - Actions

    @objc private func menuOpenMessageBoard() {
        if messageBoardWindow == nil {
            let win = KeyableMessageBoardWindow(
                contentRect: NSRect(x: 0, y: 0, width: 460, height: 520),
                styleMask: [.titled, .closable, .resizable, .miniaturizable],
                backing: .buffered,
                defer: false
            )
            win.title = "ATAX Message Board · 30-Day History"
            win.center()
            win.isReleasedWhenClosed = false
            win.delegate = self

            let content = NSView(frame: NSRect(x: 0, y: 0, width: 460, height: 520))
            content.autoresizingMask = [.width, .height]

            let header = NSTextField(labelWithString: "Unified 30-day message board with ATAX MCP agents. Older messages clear automatically.")
            header.font = NSFont.systemFont(ofSize: 11)
            header.textColor = NSColor.secondaryLabelColor
            header.frame = NSRect(x: 14, y: 488, width: 350, height: 20)
            header.autoresizingMask = [.width, .minYMargin]
            content.addSubview(header)

            let refreshBtn = NSButton(title: "Refresh", target: self, action: #selector(menuRefreshMessageBoard))
            refreshBtn.bezelStyle = .rounded
            refreshBtn.frame = NSRect(x: 374, y: 484, width: 72, height: 26)
            refreshBtn.autoresizingMask = [.minXMargin, .minYMargin]
            content.addSubview(refreshBtn)

            let scrollView = NSScrollView(frame: NSRect(x: 14, y: 74, width: 432, height: 404))
            scrollView.hasVerticalScroller = true
            scrollView.borderType = .bezelBorder
            scrollView.autoresizingMask = [.width, .height]

            let textView = NSTextView(frame: scrollView.bounds)
            textView.isEditable = false
            textView.isSelectable = true
            textView.font = NSFont.systemFont(ofSize: 13)
            textView.textContainerInset = NSSize(width: 8, height: 8)
            textView.autoresizingMask = [.width]
            scrollView.documentView = textView
            content.addSubview(scrollView)
            self.messageBoardTextView = textView

            let statusLbl = NSTextField(labelWithString: "")
            statusLbl.font = NSFont.systemFont(ofSize: 11)
            statusLbl.textColor = NSColor.secondaryLabelColor
            statusLbl.frame = NSRect(x: 14, y: 50, width: 432, height: 18)
            statusLbl.autoresizingMask = [.width, .maxYMargin]
            content.addSubview(statusLbl)
            self.messageBoardStatusLabel = statusLbl

            let input = NSTextField(frame: NSRect(x: 14, y: 14, width: 352, height: 28))
            input.placeholderString = "Reply to ATAX MCP agents..."
            input.isEditable = true
            input.isSelectable = true
            input.isEnabled = true
            input.focusRingType = .default
            input.target = self
            input.action = #selector(menuSendMessageBoardReply)
            input.autoresizingMask = [.width, .maxYMargin]
            content.addSubview(input)
            self.messageBoardInput = input

            let sendBtn = NSButton(title: "Send", target: self, action: #selector(menuSendMessageBoardReply))
            sendBtn.bezelStyle = .rounded
            sendBtn.keyEquivalent = "\r"
            sendBtn.frame = NSRect(x: 374, y: 13, width: 72, height: 30)
            sendBtn.autoresizingMask = [.minXMargin, .maxYMargin]
            content.addSubview(sendBtn)

            win.contentView = content
            self.messageBoardWindow = win
        }

        lastSeenMessageId = remoteMessages.last?.id
        renderMessageBoardContents()
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
        messageBoardWindow?.makeKeyAndOrderFront(nil)
        messageBoardWindow?.orderFrontRegardless()
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let win = self.messageBoardWindow else { return }
            NSApp.activate(ignoringOtherApps: true)
            win.makeKeyAndOrderFront(nil)
            if let input = self.messageBoardInput {
                win.makeFirstResponder(input)
            }
        }
        refreshMessagesFromServer()
        rebuildMenu()
    }

    func windowWillClose(_ notification: Notification) {
        if let closedWin = notification.object as? NSWindow, closedWin == messageBoardWindow {
            NSApp.setActivationPolicy(.accessory)
        }
    }

    @objc private func menuRefreshMessageBoard() {
        refreshMessagesFromServer()
    }

    private func renderMessageBoardContents() {
        guard let textView = messageBoardTextView else { return }
        if remoteMessages.isEmpty {
            textView.string = "No messages yet in the last 30 days.\nMessages pushed from ATAX MCP clients will appear here, and you can reply directly below."
            return
        }
        let formatted = remoteMessages.map { msg -> String in
            let who = msg.senderType == "device_user" ? "You" : (msg.senderLabel?.isEmpty == false ? msg.senderLabel! : "ATAX Agent")
            let ts = (msg.createdAt ?? "").replacingOccurrences(of: "T", with: " ").prefix(16)
            return "[\(ts)] \(who):\n\(msg.body)"
        }.joined(separator: "\n\n")
        textView.string = formatted
        textView.scrollToEndOfDocument(nil)
        lastSeenMessageId = remoteMessages.last?.id
    }

    private func refreshMessagesFromServer() {
        guard let token = resolveWorkerAuthToken(),
              let workerId = snapshot?.workerId ?? Self.resolvePlistEnvValue(key: "ATAX_WORKER_ID", agentsDir: launchAgentsDir),
              let encodedId = workerId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
              let url = URL(string: "\(activeServerBaseUrl)/api/remote/messages?workerId=\(encodedId)&limit=100") else {
            messageBoardStatusLabel?.stringValue = "Pair this Mac worker to sync live messages."
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.timeoutInterval = 15

        messageBoardStatusLabel?.stringValue = "Syncing messages…"
        URLSession.shared.dataTask(with: req) { [weak self] data, _, err in
            DispatchQueue.main.async {
                guard let self = self else { return }
                if let err = err {
                    self.messageBoardStatusLabel?.stringValue = "Sync failed: \(err.localizedDescription)"
                    return
                }
                guard let data = data,
                      let decoded = try? JSONDecoder().decode(RemoteMessagesApiResponse.self, from: data),
                      let list = decoded.messages else {
                    self.messageBoardStatusLabel?.stringValue = "Unable to decode messages."
                    return
                }
                self.remoteMessages = list
                self.messageBoardStatusLabel?.stringValue = "\(list.count) message(s) · 30-day rolling history"
                self.renderMessageBoardContents()
                self.rebuildMenu()
            }
        }.resume()
    }

    @objc private func menuSendMessageBoardReply() {
        guard let input = messageBoardInput else { return }
        let body = input.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty else { return }
        guard let token = resolveWorkerAuthToken(),
              let workerId = snapshot?.workerId ?? Self.resolvePlistEnvValue(key: "ATAX_WORKER_ID", agentsDir: launchAgentsDir),
              let url = URL(string: "\(activeServerBaseUrl)/api/remote/messages") else {
            messageBoardStatusLabel?.stringValue = "Cannot send: worker token or ID unavailable."
            return
        }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = 15
        let payload: [String: Any] = ["workerId": workerId, "body": body, "senderLabel": Host.current().localizedName ?? workerId]
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)

        input.isEnabled = false
        messageBoardStatusLabel?.stringValue = "Sending…"
        URLSession.shared.dataTask(with: req) { [weak self] data, _, err in
            DispatchQueue.main.async {
                guard let self = self else { return }
                input.isEnabled = true
                if let err = err {
                    self.messageBoardStatusLabel?.stringValue = "Send failed: \(err.localizedDescription)"
                    return
                }
                if let data = data,
                   let decoded = try? JSONDecoder().decode(RemoteMessagePostResponse.self, from: data),
                   let msg = decoded.message {
                    input.stringValue = ""
                    if !self.remoteMessages.contains(where: { $0.id == msg.id }) {
                        self.remoteMessages.append(msg)
                    }
                    self.messageBoardStatusLabel?.stringValue = "Sent"
                    self.renderMessageBoardContents()
                } else {
                    self.messageBoardStatusLabel?.stringValue = "Send failed."
                }
            }
        }.resume()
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
        postNotification(title: "ATAX Remote", subtitle: "Copied URL to clipboard")
    }

    @objc private func menuStartWorker() { runWorkerCtl(command: "start") }
    @objc private func menuStopWorker() { runWorkerCtl(command: "stop") }
    @objc private func menuRestartWorker() { runWorkerCtl(command: "restart") }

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
            postNotification(title: "ATAX Remote", subtitle: "Disabled start at login")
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
        postNotification(title: "ATAX Remote", subtitle: "Enabled start at login")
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

    @objc private func menuRePairDevice() {
        let cmd: String
        if let setupScript = resolveSetupScriptPath() {
            cmd = "\"\(setupScript)\" --no-pull --re-enroll"
        } else {
            cmd = "curl -fsSL https://github.com/dinilmusick/ATAX/releases/latest/download/install-atax-remote.sh | bash"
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
        if transitionInFlight != nil {
            return
        }
        let fm = FileManager.default
        let previousPid = self.readLivePid(snapshot: self.snapshot)
        if command == "start" {
            transitionInFlight = "starting"
            postNotification(title: "ATAX Remote", subtitle: "Starting…")
        } else if command == "stop" {
            transitionInFlight = "stopping"
            postNotification(title: "ATAX Remote", subtitle: "Stopping cleanly…")
        } else {
            transitionInFlight = "restarting"
            postNotification(title: "ATAX Remote", subtitle: "Restarting…")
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
                    try? fm.removeItem(atPath: "\(self.workspaceDir)/.atax-remote-drain")
                    try? fm.removeItem(atPath: "\(self.workspaceDir)/.atax-worker-drain")
                    process.arguments = ["-c", "if launchctl print \"gui/\(uid)/\(label)\" >/dev/null 2>&1; then launchctl kickstart \"gui/\(uid)/\(label)\"; else launchctl bootstrap \"gui/\(uid)\" \"\(plist)\" 2>/dev/null || launchctl load -w \"\(plist)\"; fi"]
                } else if command == "restart" {
                    try? fm.removeItem(atPath: "\(self.workspaceDir)/.atax-remote-drain")
                    try? fm.removeItem(atPath: "\(self.workspaceDir)/.atax-worker-drain")
                    process.arguments = ["-c", "if launchctl print \"gui/\(uid)/\(label)\" >/dev/null 2>&1; then launchctl kickstart -k \"gui/\(uid)/\(label)\"; else launchctl bootstrap \"gui/\(uid)\" \"\(plist)\" 2>/dev/null || launchctl load -w \"\(plist)\"; fi"]
                } else {
                    process.arguments = ["-c", "launchctl bootout \"gui/\(uid)/\(label)\" 2>/dev/null || launchctl unload \"\(plist)\" 2>/dev/null || true"]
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
                    self.postNotification(title: "ATAX Remote", subtitle: "Not installed yet — click Setup")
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

            if ok {
                if command == "start" || command == "restart" {
                    // Wait off the main thread for launchd/daemon respawn and fresh state before clearing transitionInFlight.
                    let deadline = Date().addingTimeInterval(20.0)
                    while Date() < deadline {
                        if let pid = self.readLivePid(snapshot: nil), pid > 0 {
                            let snap = self.readSnapshot(preferredPid: pid)
                            let st = (snap?.status ?? "").lowercased()
                            let snapMatches = (snap?.pid == nil || snap?.pid == pid)
                            let isShuttingDown = snapMatches && (st == "stopping" || st == "offline" || st == "drained")
                            if command == "start" {
                                if !isShuttingDown { break }
                            } else if let prev = previousPid {
                                if pid != prev && !isShuttingDown { break }
                            } else if !isShuttingDown {
                                break
                            }
                        }
                        Thread.sleep(forTimeInterval: 0.15)
                    }
                } else if command == "stop" {
                    let deadline = Date().addingTimeInterval(15.0)
                    while Date() < deadline {
                        if self.readLivePid(snapshot: nil) == nil {
                            break
                        }
                        Thread.sleep(forTimeInterval: 0.15)
                    }
                }
            }

            DispatchQueue.main.async {
                self.transitionInFlight = nil
                self.refreshStateAndUI()
                if ok {
                    switch command {
                    case "start":
                        self.postNotification(
                            title: "ATAX Remote",
                            subtitle: self.phase == .offline ? "Start requested — check Logs if still offline" : "Online"
                        )
                    case "stop":
                        self.postNotification(
                            title: "ATAX Remote",
                            subtitle: self.phase == .offline ? "Stopped" : "Still stopping…"
                        )
                    case "restart":
                        let msg: String
                        if self.phase == .offline {
                            msg = "Restart failed — check Logs"
                        } else if self.phase == .stopping || self.phase == .draining {
                            msg = "Still restarting…"
                        } else {
                            msg = "Restarted"
                        }
                        self.postNotification(title: "ATAX Remote", subtitle: msg)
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
