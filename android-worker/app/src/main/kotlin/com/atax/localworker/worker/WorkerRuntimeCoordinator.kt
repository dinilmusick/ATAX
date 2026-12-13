package com.atax.localworker.worker

import com.atax.localworker.config.WorkerConfig
import com.atax.localworker.model.ATAX_JSON
import com.atax.localworker.model.CompleteJobRequest
import com.atax.localworker.model.HeartbeatRequest
import com.atax.localworker.model.LogReportRequest
import com.atax.localworker.model.PollRequest
import com.atax.localworker.model.SseConnectedEvent
import com.atax.localworker.model.SseFleetEvent
import com.atax.localworker.model.AndroidAppInstallEvent
import com.atax.localworker.model.AndroidAutomationCommandEvent
import com.atax.localworker.model.RemoteMessageDto
import com.atax.localworker.model.SseJobEvent
import com.atax.localworker.model.StepReportRequest
import com.atax.localworker.model.WorkerJobDto
import com.atax.localworker.model.WorkerRegistrationRequest
import com.atax.localworker.model.WorkerRuntimeStatus
import com.atax.localworker.model.WorkerSnapshot
import com.atax.localworker.network.AtaxApiException
import com.atax.localworker.network.WorkerApiClient
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonObject
import okhttp3.Response
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.min

data class DeviceRuntimeProfile(
    val hostname: String,
    val arch: String,
    val osRelease: String,
    val cpus: Int,
    val capabilities: List<String>,
    val metadata: JsonObject,
    val envExtras: Map<String, String>,
)

class WorkerRuntimeCoordinator(
    private val config: WorkerConfig,
    private val api: WorkerApiClient,
    private val jobRunner: JobRunner,
    private val workspaceRoot: File,
    private val deviceProfileProvider: () -> DeviceRuntimeProfile,
    private val onSnapshotChanged: (WorkerSnapshot) -> Unit = {},
    private val onStoppedCallback: () -> Unit = {},
    private val onRemoteMessage: (RemoteMessageDto) -> Unit = {},
    private val onAndroidAppInstall: (AndroidAppInstallEvent) -> Unit = {},
    private val onAndroidAutomationCommand: (AndroidAutomationCommandEvent) -> Unit = {},
    private val onRealtimeConnected: () -> Unit = {},
) {
    private val _snapshot = MutableStateFlow(
        WorkerSnapshot(
            status = WorkerRuntimeStatus.STOPPED,
            workerId = config.workerId,
            fleetUrls = config.serverUrls,
        ),
    )
    val snapshot: StateFlow<WorkerSnapshot> = _snapshot.asStateFlow()

    private inline fun updateSnapshot(transform: (WorkerSnapshot) -> WorkerSnapshot) {
        _snapshot.update(transform)
        onSnapshotChanged(_snapshot.value)
    }

    private val running = AtomicBoolean(false)
    private val draining = AtomicBoolean(false)
    private val stopFinalized = AtomicBoolean(false)
    private val cancelActiveJob = AtomicBoolean(false)
    private val pollInFlight = AtomicBoolean(false)
    private val pollPending = AtomicBoolean(false)
    private val jobExecuting = AtomicBoolean(false)
    private val activeJobIdRef = AtomicReference<String?>(null)
    private val activeEventSource = AtomicReference<EventSource?>(null)

    private val controlExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "atax-worker-control").apply { isDaemon = true }
    }
    private val jobExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "atax-worker-job").apply { isDaemon = true }
    }

    @Volatile
    private var sseCursor = 0

    fun start() {
        if (!running.compareAndSet(false, true)) return
        draining.set(false)
        stopFinalized.set(false)
        cancelActiveJob.set(false)
        updateSnapshot {
            it.copy(
                status = WorkerRuntimeStatus.STARTING,
                workerId = config.workerId,
                fleetUrls = api.router.snapshotUrls(),
                draining = false,
                errorMessage = null,
            )
        }
        appendLog("Starting ATAX worker '${config.workerId}' across ${api.router.snapshotUrls().size} seed Worker(s)…")

        controlExecutor.execute {
            runLifecycleLoop()
        }
    }

    fun requestGracefulStop() {
        if (!running.get()) {
            updateSnapshot { it.copy(status = WorkerRuntimeStatus.STOPPED, draining = false) }
            onStoppedCallback()
            return
        }
        if (draining.compareAndSet(false, true)) {
            appendLog("Graceful stop requested: waiting for active task to finish cleanly…")
        }
        updateSnapshot {
            it.copy(
                status = WorkerRuntimeStatus.DRAINING,
                draining = true,
            )
        }
        if (!jobExecuting.get()) {
            finalizeStop()
        }
    }

    fun requestForceStop() {
        draining.set(true)
        cancelActiveJob.set(true)
        appendLog("Force stop requested: aborting active task and marking offline…")
        updateSnapshot {
            it.copy(
                status = WorkerRuntimeStatus.DRAINING,
                draining = true,
            )
        }
        jobRunner.forceKillActiveProcess()
        finalizeStop()
    }

    private fun runLifecycleLoop() {
        var backoffMs = 2_000L
        while (running.get() && !draining.get()) {
            try {
                registerOnce()
                backoffMs = 2_000L
                connectAndWaitForSseClose()
                if (!running.get() || draining.get()) break
                appendLog("Realtime stream closed; reconnecting across fleet in ${backoffMs / 1000}s…")
                updateSnapshot {
                    it.copy(
                        status = WorkerRuntimeStatus.RECONNECTING,
                        eventMode = "reconnecting",
                    )
                }
            } catch (err: AtaxApiException) {
                if (err.isFatalClientError) {
                    appendLog("Authentication/config error (${err.statusCode}): ${err.message}")
                    updateSnapshot {
                        it.copy(
                            status = WorkerRuntimeStatus.ERROR,
                            eventMode = "error",
                            errorMessage = err.message,
                        )
                    }
                    running.set(false)
                    closeEventSource()
                    onStoppedCallback()
                    return
                }
                appendLog("Connection failed: ${err.message}; retrying in ${backoffMs / 1000}s…")
                updateSnapshot {
                    it.copy(
                        status = WorkerRuntimeStatus.RECONNECTING,
                        eventMode = "reconnecting",
                        errorMessage = err.message,
                    )
                }
            } catch (err: Exception) {
                appendLog("Connection error: ${err.message ?: err.javaClass.simpleName}; retrying in ${backoffMs / 1000}s…")
                updateSnapshot {
                    it.copy(
                        status = WorkerRuntimeStatus.RECONNECTING,
                        eventMode = "reconnecting",
                        errorMessage = err.message,
                    )
                }
            }

            if (!running.get() || draining.get()) break
            try {
                Thread.sleep(backoffMs)
            } catch (_: InterruptedException) {
                break
            }
            backoffMs = min(30_000L, (backoffMs * 1.7).toLong())
        }
    }

    private fun registerOnce() {
        val profile = deviceProfileProvider()
        val req = WorkerRegistrationRequest(
            workerId = config.workerId,
            hostname = profile.hostname,
            platform = "android",
            arch = profile.arch,
            osRelease = profile.osRelease,
            cpus = profile.cpus,
            workspaceRoot = workspaceRoot.absolutePath,
            capabilities = profile.capabilities,
            metadata = profile.metadata,
        )
        val res = api.register(req)
        val activeUrl = api.router.currentActiveUrl()
        val urls = api.router.snapshotUrls()
        updateSnapshot {
            it.copy(
                status = if (jobExecuting.get()) WorkerRuntimeStatus.RUNNING_JOB else WorkerRuntimeStatus.CONNECTED_IDLE,
                activeServerUrl = activeUrl,
                fleetUrls = urls,
                errorMessage = null,
            )
        }
        appendLog("Registered '${config.workerId}' via $activeUrl (fleet: ${urls.joinToString(", ")})")
        if (res.fleetUrls.isEmpty()) {
            runCatching { api.verifyFleet() }
        }
    }

    private fun connectAndWaitForSseClose() {
        val urls = api.router.snapshotUrls()
        if (urls.isEmpty()) error("No ATAX Worker URLs configured")
        val targetUrl = urls[sseCursor % urls.size]
        sseCursor += 1

        val closedLatch = java.util.concurrent.CountDownLatch(1)
        val streamListener = object : EventSourceListener() {
            override fun onOpen(eventSource: EventSource, response: Response) {
                api.router.markSuccess(targetUrl)
                updateSnapshot {
                    it.copy(
                        activeServerUrl = targetUrl,
                        fleetUrls = api.router.snapshotUrls(),
                        status = when {
                            draining.get() -> WorkerRuntimeStatus.DRAINING
                            jobExecuting.get() -> WorkerRuntimeStatus.RUNNING_JOB
                            else -> WorkerRuntimeStatus.CONNECTED_IDLE
                        },
                        errorMessage = null,
                    )
                }
                appendLog("Subscribed to Realtime events via $targetUrl")
            }

            override fun onEvent(eventSource: EventSource, id: String?, type: String?, data: String) {
                handleSseEvent(type ?: "message", data)
            }

            override fun onClosed(eventSource: EventSource) {
                closedLatch.countDown()
            }

            override fun onFailure(eventSource: EventSource, t: Throwable?, response: Response?) {
                if (t != null && !draining.get()) {
                    appendLog("SSE stream error on $targetUrl: ${t.message ?: t.javaClass.simpleName}")
                } else if (response != null && !response.isSuccessful && !draining.get()) {
                    appendLog("SSE HTTP ${response.code} on $targetUrl")
                }
                closedLatch.countDown()
            }
        }

        val source = api.openEventStream(config.workerId, targetUrl, streamListener)
        activeEventSource.getAndSet(source)?.cancel()
        closedLatch.await()
        activeEventSource.compareAndSet(source, null)
    }

    internal fun handleSseEvent(eventType: String, rawData: String) {
        when (eventType) {
            "connected" -> {
                val payload = runCatching { ATAX_JSON.decodeFromString(SseConnectedEvent.serializer(), rawData) }.getOrNull()
                if (payload != null) {
                    val urls = if (payload.fleetUrls.isNotEmpty()) api.router.mergeFleet(payload.fleetUrls) else api.router.snapshotUrls()
                    updateSnapshot {
                        it.copy(
                            eventMode = payload.mode,
                            fleetUrls = urls,
                            status = when {
                                draining.get() -> WorkerRuntimeStatus.DRAINING
                                jobExecuting.get() -> WorkerRuntimeStatus.RUNNING_JOB
                                else -> WorkerRuntimeStatus.CONNECTED_IDLE
                            },
                        )
                    }
                    appendLog("Realtime mode active: ${payload.mode} (queued=${payload.hasQueuedJob})")
                    if (payload.hasQueuedJob && !draining.get()) {
                        schedulePollCycle()
                    }
                    runCatching { onRealtimeConnected() }
                }
            }
            "fleet_event" -> {
                val payload = runCatching { ATAX_JSON.decodeFromString(SseFleetEvent.serializer(), rawData) }.getOrNull()
                if (payload != null && payload.appUrl.isNotBlank()) {
                    val updated = api.router.addOrUpdateUrl(payload.appUrl, payload.status)
                    updateSnapshot { it.copy(fleetUrls = updated) }
                    appendLog("Fleet event: ${payload.appUrl} (${payload.status ?: payload.eventType})")
                }
            }
            "job_event" -> {
                val payload = runCatching { ATAX_JSON.decodeFromString(SseJobEvent.serializer(), rawData) }.getOrNull()
                    ?: return
                val activeId = activeJobIdRef.get()
                if (payload.cancelRequested && activeId != null && (payload.jobId == null || payload.jobId == activeId)) {
                    cancelActiveJob.set(true)
                    appendLog("Cancel requested via Realtime for job $activeId")
                    jobRunner.forceKillActiveProcess()
                    return
                }
                if (payload.status == "queued" && !draining.get()) {
                    val matchesWorker = payload.preferredWorkerId == null || payload.preferredWorkerId == config.workerId
                    if (matchesWorker && !jobExecuting.get()) {
                        appendLog("Job queued push event (${payload.jobId ?: "unknown"}) -> claiming…")
                        schedulePollCycle()
                    }
                }
            }
            "remote_message" -> {
                val payload = runCatching { ATAX_JSON.decodeFromString(RemoteMessageDto.serializer(), rawData) }.getOrNull()
                if (payload != null && payload.body.isNotBlank()) {
                    appendLog("Message from ${payload.senderLabel.ifBlank { payload.senderType }}")
                    runCatching { onRemoteMessage(payload) }
                }
            }
            "android_app_install" -> {
                val payload = runCatching { ATAX_JSON.decodeFromString(AndroidAppInstallEvent.serializer(), rawData) }.getOrNull()
                if (payload != null && payload.apkUrl.isNotBlank()) {
                    appendLog("APK install prompt received: ${payload.appName}")
                    runCatching { onAndroidAppInstall(payload) }
                }
            }
            "android_automation_command" -> {
                val payload = runCatching { ATAX_JSON.decodeFromString(AndroidAutomationCommandEvent.serializer(), rawData) }.getOrNull()
                if (payload != null && payload.commandId.isNotBlank()) {
                    appendLog("Android automation command received: ${payload.resolvedAction()} (${payload.commandId})")
                    runCatching { onAndroidAutomationCommand(payload) }
                }
            }
            "stream_error" -> {
                appendLog("Server pushed stream_error: $rawData")
                closeEventSource()
            }
        }
    }

    private fun schedulePollCycle() {
        if (!running.get() || draining.get()) return
        if (!pollInFlight.compareAndSet(false, true)) {
            pollPending.set(true)
            return
        }
        jobExecutor.execute {
            try {
                do {
                    pollPending.set(false)
                    if (!running.get() || draining.get() || jobExecuting.get()) break
                    val pollRes = runCatching { api.pollNextJob(PollRequest(config.workerId)) }.getOrElse { err ->
                        appendLog("Poll failed: ${err.message}")
                        null
                    }
                    if (pollRes?.cancelJobId != null && pollRes.cancelJobId == activeJobIdRef.get()) {
                        cancelActiveJob.set(true)
                        jobRunner.forceKillActiveProcess()
                    }
                    val job = pollRes?.job
                    if (job != null) {
                        executeClaimedJob(job)
                        if (!draining.get()) {
                            pollPending.set(true)
                        }
                    }
                } while (pollPending.get() && running.get() && !draining.get())
            } finally {
                pollInFlight.set(false)
                if (draining.get() && !jobExecuting.get()) {
                    finalizeStop()
                }
            }
        }
    }

    private fun executeClaimedJob(job: WorkerJobDto) {
        jobExecuting.set(true)
        activeJobIdRef.set(job.job_id)
        cancelActiveJob.set(false)
        updateSnapshot {
            it.copy(
                status = if (draining.get()) WorkerRuntimeStatus.DRAINING else WorkerRuntimeStatus.RUNNING_JOB,
                currentJobId = job.job_id,
                currentRepoName = job.repo_name,
                currentStepName = "git-checkout",
            )
        }
        appendLog("Claimed job ${job.job_id} (${job.repo_name} @ ${job.ref})")

        val profile = deviceProfileProvider()
        val result = jobRunner.execute(
            job = job,
            workspaceRoot = workspaceRoot,
            extraEnv = profile.envExtras + mapOf("ATAX_WORKER_ID" to config.workerId),
            isCancelled = { cancelActiveJob.get() },
            onStep = { step, status, exitCode ->
                updateSnapshot { it.copy(currentStepName = "$step ($status)") }
                runCatching {
                    val res = api.reportStep(job.job_id, StepReportRequest(config.workerId, step, status, exitCode))
                    if (res.cancelRequested) {
                        cancelActiveJob.set(true)
                        jobRunner.forceKillActiveProcess()
                    }
                }
            },
            onLog = { step, stream, text ->
                text.trimEnd().lines().forEach { line ->
                    if (line.isNotBlank()) appendLog("[$step] $line")
                }
                runCatching {
                    val res = api.appendLog(job.job_id, LogReportRequest(config.workerId, step, stream, text))
                    if (res.cancelRequested) {
                        cancelActiveJob.set(true)
                        jobRunner.forceKillActiveProcess()
                    }
                }
            },
        )

        runCatching {
            api.completeJob(
                job.job_id,
                CompleteJobRequest(
                    workerId = config.workerId,
                    status = result.status,
                    exitCode = result.exitCode,
                    error = result.error,
                ),
            )
        }.onFailure { err ->
            appendLog("Failed to report job completion: ${err.message}")
        }

        appendLog("Job ${job.job_id} finished: ${result.status} (exit=${result.exitCode})")
        jobExecuting.set(false)
        activeJobIdRef.set(null)
        cancelActiveJob.set(false)
        updateSnapshot {
            it.copy(
                status = if (draining.get()) WorkerRuntimeStatus.DRAINING else WorkerRuntimeStatus.CONNECTED_IDLE,
                currentJobId = null,
                currentRepoName = null,
                currentStepName = null,
            )
        }

        if (draining.get()) {
            finalizeStop()
        }
    }

    private fun finalizeStop() {
        if (!stopFinalized.compareAndSet(false, true)) return
        running.set(false)
        closeEventSource()
        Thread({
            runCatching {
                api.heartbeat(HeartbeatRequest(workerId = config.workerId, status = "offline", currentJobId = null))
                appendLog("Marked '${config.workerId}' offline on ATAX server.")
            }.onFailure { err ->
                appendLog("Offline heartbeat warning: ${err.message}")
            }
            updateSnapshot {
                it.copy(
                    status = WorkerRuntimeStatus.STOPPED,
                    eventMode = "disconnected",
                    currentJobId = null,
                    currentRepoName = null,
                    currentStepName = null,
                    draining = false,
                )
            }
            appendLog("Worker '${config.workerId}' stopped cleanly.")
            onStoppedCallback()
        }, "atax-worker-stop").apply { isDaemon = true }.start()
    }

    private fun closeEventSource() {
        activeEventSource.getAndSet(null)?.let { source ->
            runCatching { source.cancel() }
        }
    }

    fun clearLogs() {
        updateSnapshot { it.copy(logs = emptyList()) }
    }

    fun appendLog(line: String) {
        val ts = SimpleDateFormat("HH:mm:ss", Locale.US).format(Date())
        val formatted = "$ts  $line"
        updateSnapshot { prev ->
            val next = (prev.logs + formatted).takeLast(250)
            prev.copy(logs = next)
        }
    }

    fun shutdownExecutors() {
        closeEventSource()
        controlExecutor.shutdownNow()
        jobExecutor.shutdownNow()
    }
}
