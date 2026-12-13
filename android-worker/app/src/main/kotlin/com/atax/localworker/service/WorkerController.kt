package com.atax.localworker.service

import android.content.Context
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.atax.localworker.MainActivity
import com.atax.localworker.R
import com.atax.localworker.config.WorkerConfig
import com.atax.localworker.config.WorkerConfigStore
import com.atax.localworker.model.ATAX_JSON
import com.atax.localworker.model.DEFAULT_ATAX_FLEET_URLS
import com.atax.localworker.model.EnrollApprovedEvent
import com.atax.localworker.model.EnrollStartRequest
import com.atax.localworker.model.FleetResponse
import com.atax.localworker.model.AndroidAppInstallEvent
import com.atax.localworker.model.AndroidAutomationUiState
import com.atax.localworker.model.PairingState
import com.atax.localworker.model.PendingAppInstallState
import com.atax.localworker.model.RemoteMessageDto
import com.atax.localworker.model.SendMessageRequest
import com.atax.localworker.model.WorkerRuntimeStatus
import com.atax.localworker.model.WorkerSnapshot
import com.atax.localworker.model.buildPairBrowserUrl
import com.atax.localworker.network.OkHttpAtaxWorkerApiClient
import com.atax.localworker.worker.DeviceRuntimeProfile
import com.atax.localworker.worker.ApkInstaller
import com.atax.localworker.worker.JobRunner
import com.atax.localworker.worker.AndroidAutomationExecutor
import com.atax.localworker.worker.WorkerRuntimeCoordinator
import com.atax.localworker.network.WorkerApiClient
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

    private val _messages = MutableStateFlow<List<RemoteMessageDto>>(emptyList())
    val messages: StateFlow<List<RemoteMessageDto>> = _messages.asStateFlow()

    private val _pendingAppInstall = MutableStateFlow<PendingAppInstallState?>(null)
    val pendingAppInstall: StateFlow<PendingAppInstallState?> = _pendingAppInstall.asStateFlow()

    private val _automationState = MutableStateFlow(AndroidAutomationUiState())
    val automationState: StateFlow<AndroidAutomationUiState> = _automationState.asStateFlow()

    @Volatile
    private var automationExecutorRef: AndroidAutomationExecutor? = null
    @Volatile
    private var activeApiClientRef: WorkerApiClient? = null
    @Volatile
    private var activeWorkerIdRef: String = ""

    private val messageExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "atax-messages").apply { isDaemon = true }
    }
    private val installExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "atax-apk-install").apply { isDaemon = true }
    }
    private const val CHANNEL_MESSAGES = "atax_remote_messages"
    private const val CHANNEL_INSTALLS = "atax_remote_app_installs" 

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
        val capabilities = (JobRunner.detectCapabilities() + listOf("android_automation", "rich_messages", "accessibility_opt_in")).distinct()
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
                    statusMessage = "Approve code ${started.userCode} in ATAX Settings (or ask an ATAX MCP client). Waiting cleanly via Realtime push…",
                )
                if (onOpenBrowser != null) {
                    mainHandler.post {
                        onOpenBrowser(browserUrl)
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

    fun getOrCreateAutomationExecutor(context: Context): AndroidAutomationExecutor {
        automationExecutorRef?.let { return it }
        val appCtx = context.applicationContext
        val created = AndroidAutomationExecutor(
            context = appCtx,
            workerIdProvider = { activeWorkerIdRef.ifBlank { WorkerConfigStore(appCtx).load().workerId } },
            apiProvider = {
                activeApiClientRef ?: run {
                    val cfg = WorkerConfigStore(appCtx).load()
                    if (cfg.token.isBlank()) null
                    else OkHttpAtaxWorkerApiClient(
                        initialUrls = cfg.serverUrls.ifEmpty { DEFAULT_ATAX_FLEET_URLS },
                        tokenProvider = { WorkerConfigStore(appCtx).load().token },
                    )
                }
            },
            onActivityLog = { msg ->
                _snapshot.value = _snapshot.value.copy(
                    logs = (_snapshot.value.logs + "[automation] $msg").takeLast(200),
                )
            },
        )
        automationExecutorRef = created
        _automationState.value = created.uiState.value
        // Mirror updates into controller StateFlow
        Executors.newSingleThreadExecutor { r -> Thread(r, "atax-auto-state").apply { isDaemon = true } }.execute {
            kotlinx.coroutines.runBlocking {
                created.uiState.collect { st -> _automationState.value = st }
            }
        }
        return created
    }

    fun refreshAutomationState(context: Context) {
        val exec = getOrCreateAutomationExecutor(context)
        exec.refreshLocalStatus()
        exec.reportCapabilitiesAsync()
    }

    fun stopAutomation(context: Context) {
        getOrCreateAutomationExecutor(context).stopAutomationByUser()
    }

    fun resumeAutomation(context: Context) {
        getOrCreateAutomationExecutor(context).resumeAutomation()
    }

    fun resolvePendingConfirmation(context: Context, commandId: String, approved: Boolean) {
        getOrCreateAutomationExecutor(context).resolvePendingConfirmation(commandId, approved)
    }

    fun launchInstalledAppLocally(context: Context, packageName: String): Result<String> =
        getOrCreateAutomationExecutor(context).launchInstalledAppLocally(packageName)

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
        activeApiClientRef = apiClient
        activeWorkerIdRef = config.workerId
        val autoExec = getOrCreateAutomationExecutor(appCtx)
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
            onRemoteMessage = { msg ->
                handleIncomingMessage(appCtx, msg)
            },
            onAndroidAppInstall = { event ->
                handleIncomingAppInstall(appCtx, event)
            },
            onAndroidAutomationCommand = { cmd ->
                autoExec.enqueueCommand(cmd)
            },
            onRealtimeConnected = {
                autoExec.reportCapabilitiesAsync()
                messageExecutor.execute {
                    runCatching {
                        val pending = apiClient.listAndroidCommands(config.workerId, pendingOnly = true, limit = 20)
                        for (cmd in pending.commands.reversed()) {
                            autoExec.enqueueCommand(cmd)
                        }
                    }
                }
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

    fun refreshMessages(context: Context, onComplete: ((Result<List<RemoteMessageDto>>) -> Unit)? = null) {
        val appCtx = context.applicationContext
        messageExecutor.execute {
            val config = WorkerConfigStore(appCtx).load()
            if (config.token.isBlank()) {
                onComplete?.invoke(Result.success(_messages.value))
                return@execute
            }
            val result = runCatching {
                val client = OkHttpAtaxWorkerApiClient(
                    initialUrls = config.serverUrls.ifEmpty { DEFAULT_ATAX_FLEET_URLS },
                    tokenProvider = { config.token },
                )
                client.listMessages(config.workerId, limit = 100).messages
            }
            result.onSuccess { list ->
                _messages.value = list
            }
            onComplete?.invoke(result)
        }
    }

    fun sendMessage(context: Context, body: String, onComplete: (Result<RemoteMessageDto>) -> Unit) {
        val trimmed = body.trim()
        if (trimmed.isEmpty()) return
        val appCtx = context.applicationContext
        messageExecutor.execute {
            val config = WorkerConfigStore(appCtx).load()
            if (config.token.isBlank()) {
                onComplete(Result.failure(IllegalStateException("Pair this device before sending messages.")))
                return@execute
            }
            val result = runCatching {
                val client = OkHttpAtaxWorkerApiClient(
                    initialUrls = config.serverUrls.ifEmpty { DEFAULT_ATAX_FLEET_URLS },
                    tokenProvider = { config.token },
                )
                val label = listOf(Build.MANUFACTURER, Build.MODEL)
                    .filter { it.isNotBlank() }
                    .joinToString(" ")
                    .ifBlank { config.workerId }
                val res = client.sendMessage(
                    SendMessageRequest(
                        workerId = config.workerId,
                        body = trimmed,
                        senderLabel = label,
                    ),
                )
                res.message ?: throw IllegalStateException("Server returned empty message")
            }
            result.onSuccess { msg ->
                val current = _messages.value
                if (current.none { it.id == msg.id }) {
                    _messages.value = (current + msg).takeLast(200)
                }
            }
            onComplete(result)
        }
    }

    private fun handleIncomingMessage(context: Context, msg: RemoteMessageDto) {
        val current = _messages.value
        val updated = if (current.any { it.id == msg.id }) {
            current.map { if (it.id == msg.id) msg else it }
        } else {
            (current + msg).takeLast(200)
        }
        _messages.value = updated
        if (msg.senderType != "device_user") {
            postMessageNotification(context, msg)
        }
    }

    private fun handleIncomingAppInstall(context: Context, event: AndroidAppInstallEvent) {
        val appCtx = context.applicationContext
        _pendingAppInstall.value = PendingAppInstallState(
            installId = event.installId,
            appName = event.appName,
            versionName = event.versionName,
            packageName = event.packageName,
            notes = event.notes,
            status = "downloading",
        )
        installExecutor.execute {
            runCatching {
                val apkFile = ApkInstaller.downloadAndVerifyApk(appCtx, event)
                _pendingAppInstall.value = PendingAppInstallState(
                    installId = event.installId,
                    appName = event.appName,
                    versionName = event.versionName,
                    packageName = event.packageName,
                    notes = event.notes,
                    status = "ready",
                    apkFilePath = apkFile.absolutePath,
                )
                postAppInstallNotification(appCtx, event, apkFile)
            }.onFailure { err ->
                _pendingAppInstall.value = PendingAppInstallState(
                    installId = event.installId,
                    appName = event.appName,
                    versionName = event.versionName,
                    packageName = event.packageName,
                    notes = event.notes,
                    status = "error",
                    error = err.message ?: "APK download failed",
                )
            }
        }
    }

    fun launchPendingAppInstall(context: Context): Boolean {
        val pending = _pendingAppInstall.value ?: return false
        val path = pending.apkFilePath ?: return false
        val file = File(path)
        if (!file.exists()) return false
        return runCatching { ApkInstaller.launchSystemInstaller(context, file) }.getOrDefault(false)
    }

    fun dismissPendingAppInstall() {
        _pendingAppInstall.value = null
    }

    private fun ensureAlertChannel(context: Context, id: String, name: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val mgr = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            if (mgr.getNotificationChannel(id) == null) {
                mgr.createNotificationChannel(
                    NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH),
                )
            }
        }
    }

    private fun postMessageNotification(context: Context, msg: RemoteMessageDto) {
        runCatching {
            ensureAlertChannel(context, CHANNEL_MESSAGES, "ATAX Messages")
            val mgr = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            val openIntent = Intent(context, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            }
            val pi = PendingIntent.getActivity(
                context,
                msg.id.hashCode(),
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val title = "ATAX · ${msg.senderLabel.ifBlank { "Agent" }}"
            val notification = NotificationCompat.Builder(context, CHANNEL_MESSAGES)
                .setSmallIcon(R.drawable.ic_worker_notify)
                .setContentTitle(title)
                .setContentText(msg.body.take(160))
                .setStyle(NotificationCompat.BigTextStyle().bigText(msg.body))
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(pi)
                .build()
            mgr.notify(2000 + (msg.id.hashCode() and 0x3FF), notification)
        }
    }

    private fun postAppInstallNotification(context: Context, event: AndroidAppInstallEvent, apkFile: File) {
        runCatching {
            ensureAlertChannel(context, CHANNEL_INSTALLS, "ATAX App Installs")
            val mgr = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            val installIntent = if (ApkInstaller.canRequestPackageInstalls(context)) {
                ApkInstaller.buildInstallIntent(context, apkFile)
            } else {
                ApkInstaller.buildManageUnknownSourcesIntent(context)
            }
            val pi = PendingIntent.getActivity(
                context,
                event.installId.hashCode(),
                installIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val subtitle = listOfNotNull(event.versionName?.let { "v$it" }, event.notes).joinToString(" · ")
                .ifBlank { "Tap to install via Android system installer" }
            val notification = NotificationCompat.Builder(context, CHANNEL_INSTALLS)
                .setSmallIcon(R.drawable.ic_worker_notify)
                .setContentTitle("Install ATAX App: ${event.appName}")
                .setContentText(subtitle)
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(pi)
                .build()
            mgr.notify(3000 + (event.installId.hashCode() and 0x3FF), notification)
        }
    }
}
