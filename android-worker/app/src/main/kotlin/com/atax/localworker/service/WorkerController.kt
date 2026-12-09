package com.atax.localworker.service

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import androidx.core.content.ContextCompat
import com.atax.localworker.config.WorkerConfig
import com.atax.localworker.config.WorkerConfigStore
import com.atax.localworker.model.ATAX_JSON
import com.atax.localworker.model.DEFAULT_ATAX_FLEET_URLS
import com.atax.localworker.model.EnrollApprovedEvent
import com.atax.localworker.model.EnrollStartRequest
import com.atax.localworker.model.FleetResponse
import com.atax.localworker.model.PairingState
import com.atax.localworker.model.WorkerRuntimeStatus
import com.atax.localworker.model.WorkerSnapshot
import com.atax.localworker.model.buildPairBrowserUrl
import com.atax.localworker.network.OkHttpAtaxWorkerApiClient
import com.atax.localworker.worker.DeviceRuntimeProfile
import com.atax.localworker.worker.JobRunner
import com.atax.localworker.worker.WorkerRuntimeCoordinator
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Response
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import java.io.File
import java.net.URI
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

object WorkerServiceController {
    private val _snapshot = MutableStateFlow(WorkerSnapshot())
    val snapshot: StateFlow<WorkerSnapshot> = _snapshot.asStateFlow()

    private val _pairingState = MutableStateFlow(PairingState())
    val pairingState: StateFlow<PairingState> = _pairingState.asStateFlow()

    @Volatile
    private var coordinator: WorkerRuntimeCoordinator? = null
    private val pairingCancelled = AtomicBoolean(false)
    private val pairingEventSource = AtomicReference<EventSource?>(null)
    private val testExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "atax-conn-test").apply { isDaemon = true }
    }
    private val pairingExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "atax-device-pair").apply { isDaemon = true }
    }

    fun workspaceRoot(context: Context): File =
        File(context.applicationContext.filesDir, "atax-workspaces").apply { mkdirs() }

    fun buildDeviceProfile(context: Context): DeviceRuntimeProfile {
        val appCtx = context.applicationContext
        val batteryMgr = appCtx.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        val batteryPct = batteryMgr?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)?.takeIf { it in 0..100 }
        val isCharging = batteryMgr?.isCharging ?: false
        val arch = Build.SUPPORTED_ABIS.firstOrNull().orEmpty().ifBlank { "arm64-v8a" }
        val manufacturerModel = listOf(Build.MANUFACTURER, Build.MODEL)
            .filter { it.isNotBlank() }
            .joinToString(" ")
            .ifBlank { "Android Device" }
        val capabilities = JobRunner.detectCapabilities()
        val metadata = buildJsonObject {
            put("deviceModel", manufacturerModel)
            put("androidSdk", Build.VERSION.SDK_INT)
            put("androidRelease", Build.VERSION.RELEASE ?: "unknown")
            put("eventDriven", true)
            if (batteryPct != null) put("batteryPercent", batteryPct)
            put("charging", isCharging)
        }
        val envExtras = buildMap {
            put("ATAX_DEVICE_MODEL", manufacturerModel)
            put("ATAX_ANDROID_SDK", Build.VERSION.SDK_INT.toString())
            if (batteryPct != null) put("ATAX_DEVICE_BATTERY", batteryPct.toString())
            put("ATAX_DEVICE_CHARGING", isCharging.toString())
        }
        return DeviceRuntimeProfile(
            hostname = manufacturerModel,
            arch = arch,
            osRelease = "android-${Build.VERSION.RELEASE ?: Build.VERSION.SDK_INT}",
            cpus = Runtime.getRuntime().availableProcessors().coerceAtLeast(1),
            capabilities = capabilities,
            metadata = metadata,
            envExtras = envExtras,
        )
    }

    fun startPairingService(context: Context) {
        val intent = Intent(context.applicationContext, AtaxWorkerService::class.java).apply {
            action = AtaxWorkerService.ACTION_PAIR
        }
        ContextCompat.startForegroundService(context.applicationContext, intent)
    }

    fun startForegroundWorker(context: Context) {
        val intent = Intent(context.applicationContext, AtaxWorkerService::class.java).apply {
            action = AtaxWorkerService.ACTION_START
        }
        ContextCompat.startForegroundService(context.applicationContext, intent)
    }

    fun requestGracefulStop(context: Context) {
        val coord = coordinator
        if (coord != null) {
            val intent = Intent(context.applicationContext, AtaxWorkerService::class.java).apply {
                action = AtaxWorkerService.ACTION_GRACEFUL_STOP
            }
            runCatching { context.applicationContext.startService(intent) }
                .onFailure { coord.requestGracefulStop() }
        }
    }

    fun requestForceStop(context: Context) {
        val coord = coordinator
        if (coord != null) {
            coord.requestForceStop()
        } else {
            context.applicationContext.stopService(Intent(context.applicationContext, AtaxWorkerService::class.java))
        }
    }

    fun clearLogs() {
        val active = coordinator
        if (active != null) {
            active.clearLogs()
        } else {
            _snapshot.value = _snapshot.value.copy(logs = emptyList())
        }
    }

    fun isIgnoringBatteryOptimizations(context: Context): Boolean {
        val pm = context.applicationContext.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return true
        return pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    fun verifyConfigConnection(config: WorkerConfig, onResult: (Result<FleetResponse>) -> Unit) {
        testExecutor.execute {
            val client = OkHttpAtaxWorkerApiClient(
                initialUrls = config.serverUrls.ifEmpty { DEFAULT_ATAX_FLEET_URLS },
                tokenProvider = { config.token },
            )
            val result = runCatching { client.verifyFleet() }
            onResult(result)
        }
    }

    fun startAutomaticPairing(
        context: Context,
        config: WorkerConfig,
        onOpenBrowser: ((String) -> Unit)? = null,
        onFinished: (Boolean) -> Unit = { paired -> if (paired) startForegroundWorker(context) },
    ) {
        val appCtx = context.applicationContext
        val mainHandler = Handler(Looper.getMainLooper())
        cancelPairing()
        pairingCancelled.set(false)
        _pairingState.value = PairingState(
            pairingActive = true,
            statusMessage = "Contacting ATAX Workers to start automatic pairing…",
        )

        pairingExecutor.execute {
            try {
                val client = OkHttpAtaxWorkerApiClient(
                    initialUrls = config.serverUrls.ifEmpty { DEFAULT_ATAX_FLEET_URLS },
                    tokenProvider = { "" },
                )
                val profile = buildDeviceProfile(appCtx)
                val started = client.startEnrollment(
                    EnrollStartRequest(
                        workerId = config.workerId,
                        hostname = profile.hostname,
                        platform = "android",
                        arch = profile.arch,
                    ),
                )
                if (pairingCancelled.get()) {
                    onFinished(false)
                    return@execute
                }

                val originUrl = runCatching {
                    val u = URI(started.verificationUrl)
                    "${u.scheme}://${u.authority}"
                }.getOrNull() ?: client.router.currentActiveUrl() ?: DEFAULT_ATAX_FLEET_URLS.first()
                val browserUrl = buildPairBrowserUrl(started.verificationUrl)

                _pairingState.value = PairingState(
                    pairingActive = true,
                    userCode = started.userCode,
                    verificationUrl = browserUrl,
                    statusMessage = "Approve code ${started.userCode} via Google Sign-In in browser (or ask ATAX MCP agent). Waiting cleanly via Realtime push…",
                )
                mainHandler.post {
                    if (onOpenBrowser != null) {
                        onOpenBrowser(browserUrl)
                    } else {
                        runCatching {
                            val launch = Intent(Intent.ACTION_VIEW, Uri.parse(browserUrl))
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            appCtx.startActivity(launch)
                        }
                    }
                }

                var pairedToken: String? = null
                var pairedFleet: List<String> = started.fleetUrls
                var terminalError: String? = null
                var streamAttempt = 0

                while (!pairingCancelled.get() && pairedToken == null && terminalError == null && streamAttempt < 20) {
                    streamAttempt += 1
                    val latch = CountDownLatch(1)
                    val listener = object : EventSourceListener() {
                        override fun onEvent(eventSource: EventSource, id: String?, type: String?, data: String) {
                            when (type) {
                                "approved" -> {
                                    val approved = runCatching {
                                        ATAX_JSON.decodeFromString(EnrollApprovedEvent.serializer(), data)
                                    }.getOrNull()
                                    if (approved != null && approved.token.isNotBlank()) {
                                        pairedToken = approved.token
                                        if (approved.fleetUrls.isNotEmpty()) pairedFleet = approved.fleetUrls
                                        eventSource.cancel()
                                        latch.countDown()
                                    }
                                }
                                "denied" -> {
                                    terminalError = "Device pairing was denied by owner."
                                    eventSource.cancel()
                                    latch.countDown()
                                }
                                "expired", "claimed" -> {
                                    terminalError = "Pairing session $type; tap Pair again."
                                    eventSource.cancel()
                                    latch.countDown()
                                }
                            }
                        }

                        override fun onClosed(eventSource: EventSource) {
                            latch.countDown()
                        }

                        override fun onFailure(eventSource: EventSource, t: Throwable?, response: Response?) {
                            if (response != null && response.code in listOf(401, 404, 410)) {
                                terminalError = "Pairing session closed (HTTP ${response.code})."
                            }
                            latch.countDown()
                        }
                    }

                    val source = client.openEnrollEventStream(started.sessionId, started.pairSecret, originUrl, listener)
                    pairingEventSource.getAndSet(source)?.cancel()
                    latch.await()
                    pairingEventSource.compareAndSet(source, null)

                    if (!pairingCancelled.get() && pairedToken == null && terminalError == null) {
                        Thread.sleep(1_000)
                    }
                }

                if (pairingCancelled.get()) {
                    _pairingState.value = PairingState()
                    onFinished(false)
                    return@execute
                }

                val finalToken = pairedToken
                if (finalToken.isNullOrBlank()) {
                    _pairingState.value = PairingState(
                        pairingActive = false,
                        userCode = started.userCode,
                        error = terminalError ?: "Timed out waiting for owner approval.",
                    )
                    onFinished(false)
                    return@execute
                }

                val mergedUrls = (config.serverUrls + pairedFleet).distinct().joinToString(",")
                WorkerConfigStore(appCtx).save(
                    workerId = config.workerId,
                    serverUrlsText = mergedUrls,
                    token = finalToken,
                    autoStartOnBoot = config.autoStartOnBoot,
                )
                _pairingState.value = PairingState(
                    pairingActive = false,
                    statusMessage = "Paired cleanly! Starting ATAX worker service…",
                )
                onFinished(true)
            } catch (err: Exception) {
                if (!pairingCancelled.get()) {
                    _pairingState.value = PairingState(
                        pairingActive = false,
                        error = err.message ?: "Automatic pairing failed.",
                    )
                }
                onFinished(false)
            }
        }
    }

    fun cancelPairing() {
        pairingCancelled.set(true)
        pairingEventSource.getAndSet(null)?.let { runCatching { it.cancel() } }
        _pairingState.value = PairingState()
    }

    internal fun createOrGetCoordinator(
        context: Context,
        onStopped: () -> Unit,
    ): WorkerRuntimeCoordinator {
        coordinator?.let { return it }
        val appCtx = context.applicationContext
        val config = WorkerConfigStore(appCtx).load()
        val apiClient = OkHttpAtaxWorkerApiClient(
            initialUrls = config.serverUrls,
            tokenProvider = { WorkerConfigStore(appCtx).load().token },
        )
        val jobRunner = JobRunner { url, onStream -> apiClient.downloadBytes(url, onStream) }
        val created = WorkerRuntimeCoordinator(
            config = config,
            api = apiClient,
            jobRunner = jobRunner,
            workspaceRoot = workspaceRoot(appCtx),
            deviceProfileProvider = { buildDeviceProfile(appCtx) },
            onSnapshotChanged = { snap -> _snapshot.value = snap },
            onStoppedCallback = {
                onStopped()
            },
        )
        coordinator = created
        _snapshot.value = created.snapshot.value
        return created
    }

    internal fun releaseCoordinator() {
        coordinator?.shutdownExecutors()
        coordinator = null
        _snapshot.value = _snapshot.value.copy(
            status = WorkerRuntimeStatus.STOPPED,
            eventMode = "disconnected",
            currentJobId = null,
            currentRepoName = null,
            currentStepName = null,
            draining = false,
        )
    }
}
