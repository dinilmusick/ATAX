import Foundation

let fm = FileManager.default
let home = fm.homeDirectoryForCurrentUser.path
let plistInfo = Bundle.main.infoDictionary ?? [:]

let repoDir = [
    plistInfo["AtaxRepoDir"] as? String,
    "\(home)/Desktop/Projects/Javascript/ATAX",
    "\(home)/ATAX",
].compactMap { $0 }.first(where: {
    fm.fileExists(atPath: "\($0)/local-worker/worker-ctl.sh")
}) ?? "\(home)/ATAX"

let workerCtl = "\(repoDir)/local-worker/worker-ctl.sh"
let workspaceDir = (plistInfo["AtaxWorkspaceDir"] as? String)
    ?? ProcessInfo.processInfo.environment["ATAX_WORKSPACE_DIR"]
    ?? "\(home)/atax-workspaces"
let pidFile = "\(workspaceDir)/.atax-worker.pid"
let drainFile = "\(workspaceDir)/.atax-worker-drain"

func isWorkerRunning() -> Bool {
    guard let raw = try? String(contentsOfFile: pidFile, encoding: .utf8) else { return false }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let pid = Int32(trimmed), pid > 0 else { return false }
    return kill(pid, 0) == 0
}

func notify(_ msg: String) {
    let clean = msg.replacingOccurrences(of: "\"", with: "'")
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
    p.arguments = ["-e", "display notification \"\(clean)\" with title \"ATAX Worker\""]
    try? p.run()
}

if !fm.fileExists(atPath: workerCtl) {
    notify("worker-ctl.sh not found in \(repoDir)")
    exit(1)
}

var env = ProcessInfo.processInfo.environment
env["HOME"] = home
env["ATAX_WORKSPACE_DIR"] = workspaceDir
env["PATH"] = "/usr/local/opt/node@20/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:\(home)/.local/bin"

let running = isWorkerRunning()
let draining = fm.fileExists(atPath: drainFile)

if running && draining {
    notify("Worker is already draining active tasks cleanly…")
    exit(0)
}

let cmd = running ? "stop" : "start"
notify(running
    ? "Graceful stop: finishing active tasks before stopping…"
    : "Starting ATAX local worker…"
)

let task = Process()
task.executableURL = URL(fileURLWithPath: "/bin/bash")
task.arguments = [workerCtl, cmd]
task.environment = env
let errPipe = Pipe()
task.standardError = errPipe
try? task.run()
task.waitUntilExit()

if task.terminationStatus == 0 {
    notify(cmd == "start"
        ? "ATAX Worker Online (Realtime SSE)"
        : "ATAX Worker stopped cleanly"
    )
} else {
    let errText = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? "Command failed"
    notify("Error: \(errText.prefix(120))")
    exit(task.terminationStatus)
}
