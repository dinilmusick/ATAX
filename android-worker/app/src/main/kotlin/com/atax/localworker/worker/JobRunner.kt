package com.atax.localworker.worker

import com.atax.localworker.model.WorkerJobDto
import com.atax.localworker.model.buildGitHubArchiveUrl
import com.atax.localworker.model.resolveSafeRepoDir
import java.io.BufferedReader
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.io.InputStreamReader
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import java.util.zip.ZipInputStream
import kotlin.concurrent.thread

data class JobExecutionResult(
    val status: String,
    val exitCode: Int,
    val error: String? = null,
)

class JobRunner(
    private val gitBinaryProvider: () -> String? = { findGitBinary() },
    private val archiveDownloader: (url: String, onStream: (InputStream) -> Unit) -> Unit,
) {
    private val activeProcess = AtomicReference<Process?>(null)

    fun forceKillActiveProcess() {
        val proc = activeProcess.getAndSet(null) ?: return
        runCatching { proc.destroyForcibly() }
    }

    fun execute(
        job: WorkerJobDto,
        workspaceRoot: File,
        extraEnv: Map<String, String>,
        isCancelled: () -> Boolean,
        onStep: (step: String, status: String, exitCode: Int?) -> Unit,
        onLog: (step: String, stream: String, text: String) -> Unit,
    ): JobExecutionResult {
        return try {
            workspaceRoot.mkdirs()
            val repoDir = resolveSafeRepoDir(workspaceRoot, job.repo_name)
            val env = buildProcessEnv(workspaceRoot, repoDir, extraEnv, job.env)
            val timeoutMs = job.timeout_ms.coerceIn(5_000L, 3_600_000L)

            onStep("git-checkout", "started", null)
            val checkoutCode = checkoutRepository(
                job = job,
                workspaceRoot = workspaceRoot,
                repoDir = repoDir,
                env = env,
                timeoutMs = timeoutMs,
                isCancelled = isCancelled,
                onLog = { stream, line -> onLog("git-checkout", stream, line) },
            )
            onStep("git-checkout", if (checkoutCode == 0) "succeeded" else "failed", checkoutCode)

            if (isCancelled()) {
                return JobExecutionResult(status = "cancelled", exitCode = 130)
            }
            if (checkoutCode != 0) {
                return JobExecutionResult(
                    status = "failed",
                    exitCode = checkoutCode,
                    error = "Repository checkout failed (exit $checkoutCode)",
                )
            }

            for (step in job.steps) {
                if (isCancelled()) {
                    return JobExecutionResult(status = "cancelled", exitCode = 130)
                }
                onStep(step.name, "started", null)
                val code = runShellCommand(
                    cmd = step.cmd,
                    cwd = repoDir,
                    env = env,
                    timeoutMs = timeoutMs,
                    isCancelled = isCancelled,
                    onLog = { stream, line -> onLog(step.name, stream, line) },
                )
                onStep(step.name, if (code == 0) "succeeded" else "failed", code)

                if (isCancelled()) {
                    return JobExecutionResult(status = "cancelled", exitCode = 130)
                }
                if (code != 0) {
                    return JobExecutionResult(
                        status = "failed",
                        exitCode = code,
                        error = "Step \"${step.name}\" failed with exit code $code",
                    )
                }
            }

            JobExecutionResult(status = "succeeded", exitCode = 0)
        } catch (err: Exception) {
            if (isCancelled()) {
                JobExecutionResult(status = "cancelled", exitCode = 130)
            } else {
                JobExecutionResult(
                    status = "failed",
                    exitCode = 1,
                    error = err.message ?: "Job execution failed",
                )
            }
        } finally {
            activeProcess.set(null)
        }
    }

    private fun checkoutRepository(
        job: WorkerJobDto,
        workspaceRoot: File,
        repoDir: File,
        env: Map<String, String>,
        timeoutMs: Long,
        isCancelled: () -> Boolean,
        onLog: (stream: String, text: String) -> Unit,
    ): Int {
        val gitBin = gitBinaryProvider()
        if (gitBin != null) {
            onLog("stdout", "Using system git binary: $gitBin\n")
            val gitMetaDir = File(repoDir, ".git")
            var code = if (!gitMetaDir.exists()) {
                runArgv(listOf(gitBin, "clone", job.repo_url, repoDir.absolutePath), workspaceRoot, env, timeoutMs, isCancelled, onLog)
            } else {
                runArgv(listOf(gitBin, "fetch", "--all", "--prune"), repoDir, env, timeoutMs, isCancelled, onLog)
            }
            if (code == 0 && !isCancelled()) {
                code = runArgv(listOf(gitBin, "checkout", job.ref.ifBlank { "main" }), repoDir, env, timeoutMs, isCancelled, onLog)
            }
            if (code == 0 && !isCancelled()) {
                runArgv(listOf(gitBin, "pull", "--ff-only"), repoDir, env, timeoutMs, isCancelled, onLog)
            }
            return code
        }

        val archiveUrl = buildGitHubArchiveUrl(job.repo_url, job.ref)
            ?: job.repo_url.trim().takeIf { it.endsWith(".zip", ignoreCase = true) }

        if (archiveUrl == null) {
            onLog(
                "stderr",
                "No native git binary on device and repo_url is not a supported GitHub/ZIP archive: ${job.repo_url}\n",
            )
            return 1
        }

        onLog("stdout", "Fetching archive ($archiveUrl) into ${repoDir.absolutePath}\n")
        if (repoDir.exists()) {
            repoDir.deleteRecursively()
        }
        repoDir.mkdirs()

        archiveDownloader(archiveUrl) { rawStream ->
            extractArchiveSafely(rawStream, repoDir)
        }
        onLog("stdout", "Extracted repository ref '${job.ref.ifBlank { "main" }}' cleanly.\n")
        return 0
    }

    private fun runShellCommand(
        cmd: String,
        cwd: File,
        env: Map<String, String>,
        timeoutMs: Long,
        isCancelled: () -> Boolean,
        onLog: (stream: String, text: String) -> Unit,
    ): Int {
        val shellBin = findShellBinary()
        return runArgv(listOf(shellBin, "-c", cmd), cwd, env, timeoutMs, isCancelled, onLog)
    }

    private fun runArgv(
        command: List<String>,
        cwd: File,
        env: Map<String, String>,
        timeoutMs: Long,
        isCancelled: () -> Boolean,
        onLog: (stream: String, text: String) -> Unit,
    ): Int {
        val pb = ProcessBuilder(command)
            .directory(cwd)
        pb.environment().putAll(env)
        val process = pb.start()
        activeProcess.set(process)

        val stdoutThread = thread(start = true, isDaemon = true, name = "atax-stdout") {
            BufferedReader(InputStreamReader(process.inputStream)).use { reader ->
                val chunk = StringBuilder()
                var line = reader.readLine()
                while (line != null) {
                    chunk.append(line).append('\n')
                    if (chunk.length >= 1024) {
                        onLog("stdout", chunk.toString())
                        chunk.setLength(0)
                    }
                    line = reader.readLine()
                }
                if (chunk.isNotEmpty()) {
                    onLog("stdout", chunk.toString())
                }
            }
        }

        val stderrThread = thread(start = true, isDaemon = true, name = "atax-stderr") {
            BufferedReader(InputStreamReader(process.errorStream)).use { reader ->
                val chunk = StringBuilder()
                var line = reader.readLine()
                while (line != null) {
                    chunk.append(line).append('\n')
                    if (chunk.length >= 1024) {
                        onLog("stderr", chunk.toString())
                        chunk.setLength(0)
                    }
                    line = reader.readLine()
                }
                if (chunk.isNotEmpty()) {
                    onLog("stderr", chunk.toString())
                }
            }
        }

        val deadline = System.currentTimeMillis() + timeoutMs
        while (process.isAlive) {
            if (isCancelled()) {
                process.destroy()
                if (!process.waitFor(1500, TimeUnit.MILLISECONDS)) {
                    process.destroyForcibly()
                }
                break
            }
            if (System.currentTimeMillis() > deadline) {
                onLog("stderr", "Step timed out after ${timeoutMs}ms\n")
                process.destroy()
                if (!process.waitFor(1500, TimeUnit.MILLISECONDS)) {
                    process.destroyForcibly()
                }
                stdoutThread.join(1000)
                stderrThread.join(1000)
                activeProcess.compareAndSet(process, null)
                return 124
            }
            process.waitFor(250, TimeUnit.MILLISECONDS)
        }

        stdoutThread.join(1500)
        stderrThread.join(1500)
        activeProcess.compareAndSet(process, null)
        return runCatching { process.exitValue() }.getOrDefault(1)
    }

    companion object {
        private val GIT_CANDIDATES = listOf(
            "/data/data/com.termux/files/usr/bin/git",
            "/system/bin/git",
            "/system/xbin/git",
            "/usr/bin/git",
        )

        private val TERMUX_BIN = "/data/data/com.termux/files/usr/bin"

        fun findGitBinary(): String? =
            GIT_CANDIDATES.firstOrNull { path ->
                val f = File(path)
                f.exists() && f.canExecute()
            }

        fun findShellBinary(): String =
            listOf("/system/bin/sh", "/bin/sh").firstOrNull { File(it).canExecute() } ?: "/system/bin/sh"

        fun detectCapabilities(): List<String> {
            val caps = mutableListOf("android", "sh", "github-archive")
            if (findGitBinary() != null) caps.add("git")
            val optionalBins = listOf("curl", "toybox", "python3", "node", "sqlite3")
            for (name in optionalBins) {
                val paths = listOf(
                    "$TERMUX_BIN/$name",
                    "/system/bin/$name",
                    "/system/xbin/$name",
                    "/usr/bin/$name",
                )
                if (paths.any { p -> File(p).let { it.exists() && it.canExecute() } }) {
                    caps.add(name)
                }
            }
            return caps.distinct()
        }

        fun buildProcessEnv(
            workspaceRoot: File,
            repoDir: File,
            extraEnv: Map<String, String>,
            jobEnv: Map<String, String>,
        ): Map<String, String> {
            val merged = LinkedHashMap<String, String>()
            merged.putAll(System.getenv())
            val existingPath = merged["PATH"].orEmpty()
            val pathParts = mutableListOf<String>()
            if (File(TERMUX_BIN).isDirectory) pathParts.add(TERMUX_BIN)
            if (existingPath.isNotBlank()) pathParts.add(existingPath)
            pathParts.add("/system/bin")
            merged["PATH"] = pathParts.distinct().joinToString(":")
            merged["HOME"] = workspaceRoot.absolutePath
            merged["TMPDIR"] = File(workspaceRoot, ".tmp").apply { mkdirs() }.absolutePath
            merged["ATAX_WORKSPACE_DIR"] = workspaceRoot.absolutePath
            merged["ATAX_REPO_DIR"] = repoDir.absolutePath
            merged.putAll(extraEnv)
            merged.putAll(jobEnv)
            return merged
        }

        /**
         * Extracts GitHub/zipball archives safely into [destDir], stripping the common
         * `<repo>-<ref>/` top-level directory prefix when all entries share one.
         */
        fun extractArchiveSafely(input: InputStream, destDir: File) {
            val staged = File(destDir.parentFile, ".stage-${destDir.name}-${System.nanoTime()}")
            staged.mkdirs()
            try {
                val stagedCanonical = staged.canonicalFile
                val rootPrefix = stagedCanonical.path.trimEnd(File.separatorChar) + File.separatorChar
                val topLevelEntries = LinkedHashSet<String>()

                ZipInputStream(input).use { zip ->
                    var entry = zip.nextEntry
                    val buffer = ByteArray(16 * 1024)
                    while (entry != null) {
                        val rel = entry.name.trimStart('/')
                        if (rel.isNotEmpty()) {
                            topLevelEntries.add(rel.substringBefore('/'))
                            val outFile = File(stagedCanonical, rel).canonicalFile
                            require(outFile.path.startsWith(rootPrefix)) {
                                "Rejected unsafe zip entry path: ${entry.name}"
                            }
                            if (entry.isDirectory) {
                                outFile.mkdirs()
                            } else {
                                outFile.parentFile?.mkdirs()
                                FileOutputStream(outFile).use { fos ->
                                    while (true) {
                                        val read = zip.read(buffer)
                                        if (read <= 0) break
                                        fos.write(buffer, 0, read)
                                    }
                                }
                            }
                        }
                        zip.closeEntry()
                        entry = zip.nextEntry
                    }
                }

                val children = staged.listFiles().orEmpty()
                val sourceRoot = if (children.size == 1 && children[0].isDirectory) {
                    children[0]
                } else {
                    staged
                }
                sourceRoot.listFiles().orEmpty().forEach { child ->
                    child.copyRecursively(File(destDir, child.name), overwrite = true)
                }
            } finally {
                staged.deleteRecursively()
            }
        }
    }
}
