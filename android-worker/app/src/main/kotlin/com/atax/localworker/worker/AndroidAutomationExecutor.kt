package com.atax.localworker.worker

import android.app.ActivityManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import com.atax.localworker.MainActivity
import com.atax.localworker.R
import com.atax.localworker.accessibility.AtaxAccessibilityService
import com.atax.localworker.message.SafeUrlValidator
import com.atax.localworker.model.ATAX_JSON
import com.atax.localworker.model.AndroidAppInventoryResponse
import com.atax.localworker.model.AndroidAutomationActions
import com.atax.localworker.model.AndroidAutomationActivityRecord
import com.atax.localworker.model.AndroidAutomationCommandEvent
import com.atax.localworker.model.AndroidAutomationResultRequest
import com.atax.localworker.model.AndroidAutomationUiState
import com.atax.localworker.model.AndroidCapabilitiesReportRequest
import com.atax.localworker.model.AndroidCommandStatuses
import com.atax.localworker.model.PendingConfirmationRequest
import com.atax.localworker.model.UiWindowSnapshotDto
import com.atax.localworker.network.WorkerApiClient
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.time.Instant
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Executes typed Android automation commands received via ATAX Realtime SSE / catch-up queue.
 *
 * Truthfulness & Safety guarantees:
 * - Never claims an app or URL launched when Android background Activity launch restrictions apply:
 *   posts an explicit notification PendingIntent and reports `requires_user_action`.
 * - Enforces `AndroidAutomationGuard` (workerId, allowlist, expiry, idempotency, sensitive confirmation).
 * - Reports real AccessibilityService enabled/running/revoked state.
 * - Supports immediate user emergency Stop Automation.
 */
class AndroidAutomationExecutor(
    context: Context,
    private val workerIdProvider: () -> String,
    private val apiProvider: () -> WorkerApiClient?,
    private val onActivityLog: (String) -> Unit = {},
) {
    private val appContext = context.applicationContext
    private val catalog = AndroidAppCatalog(appContext)
    private val guard = AndroidAutomationGuard()
    private val stoppedByUser = AtomicBoolean(false)
    private val pendingConfirmations = ConcurrentHashMap<String, CompletableFuture<Boolean>>()

    private val executor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "atax-android-automation").apply { isDaemon = true }
    }

    private val _uiState = MutableStateFlow(AndroidAutomationUiState())
    val uiState: StateFlow<AndroidAutomationUiState> = _uiState.asStateFlow()

    init {
        AtaxAccessibilityService.onStateChangedListener = { running, revokedAt ->
            refreshLocalStatus(revokedAtOverride = revokedAt)
            if (!running) {
                onActivityLog("AccessibilityService disconnected or revoked; accessibility commands will be rejected.")
            } else {
                onActivityLog("AccessibilityService connected and ready.")
            }
            reportCapabilitiesAsync()
        }
        refreshLocalStatus()
    }

    fun refreshLocalStatus(revokedAtOverride: String? = null) {
        val enabled = AtaxAccessibilityService.isEnabledInSettings(appContext)
        val running = AtaxAccessibilityService.isServiceRunning()
        val apps = runCatching { catalog.listLaunchableApps(workerIdProvider(), offset = 0, limit = 200) }.getOrNull()
        _uiState.update { prev ->
            prev.copy(
                accessibilityEnabled = enabled,
                accessibilityServiceRunning = running,
                accessibilityRevokedAt = if (enabled && running) null else (revokedAtOverride ?: AtaxAccessibilityService.lastRevokedAt() ?: prev.accessibilityRevokedAt),
                automationStoppedByUser = stoppedByUser.get(),
                installedApps = apps?.apps ?: prev.installedApps,
                installedAppCount = apps?.totalCount ?: prev.installedAppCount,
            )
        }
    }

    fun resumeAutomation() {
        stoppedByUser.set(false)
        _uiState.update { it.copy(automationStoppedByUser = false, lastError = null) }
        onActivityLog("Automation resumed by user.")
        reportCapabilitiesAsync()
    }

    fun stopAutomationByUser() {
        stoppedByUser.set(true)
        AtaxAccessibilityService.requestStopActiveOperations()
        for ((_, future) in pendingConfirmations) {
            future.complete(false)
        }
        pendingConfirmations.clear()
        _uiState.update {
            it.copy(
                automationStoppedByUser = true,
                activeCommandId = null,
                activeAction = null,
                activeSummary = null,
                pendingConfirmation = null,
                lastError = "Automation paused by user.",
            )
        }
        onActivityLog("User pressed Stop Automation: paused incoming automation commands.")
        reportCapabilitiesAsync()
    }

    fun resolvePendingConfirmation(commandId: String, approved: Boolean) {
        val future = pendingConfirmations.remove(commandId)
        future?.complete(approved)
        _uiState.update { prev ->
            if (prev.pendingConfirmation?.commandId == commandId) {
                prev.copy(pendingConfirmation = null)
            } else {
                prev
            }
        }
    }

    fun launchInstalledAppLocally(packageName: String): Result<String> {
        val resolution = catalog.resolveLaunch(packageName)
        if (resolution.status != AndroidAppCatalog.LaunchabilityStatus.LAUNCHABLE || resolution.intent == null) {
            return Result.failure(IllegalStateException(resolution.detail))
        }
        return runCatching {
            appContext.startActivity(resolution.intent)
            "Launched ${resolution.label ?: packageName}"
        }
    }

    fun reportCapabilitiesAsync() {
        executor.execute {
            reportCapabilitiesSync()
        }
    }

    fun reportCapabilitiesSync() {
        val api = apiProvider() ?: return
        val workerId = workerIdProvider().trim()
        if (workerId.isEmpty()) return
        val state = _uiState.value
        val enabled = AtaxAccessibilityService.isEnabledInSettings(appContext)
        val running = AtaxAccessibilityService.isServiceRunning()
        val appCount = runCatching { catalog.countLaunchableApps() }.getOrDefault(state.installedAppCount)
        val model = listOf(Build.MANUFACTURER, Build.MODEL).filter { it.isNotBlank() }.joinToString(" ")
        runCatching {
            api.reportAndroidCapabilities(
                AndroidCapabilitiesReportRequest(
                    workerId = workerId,
                    accessibilityEnabled = enabled,
                    accessibilityServiceRunning = running,
                    foregroundActive = isAppInForeground(),
                    activeCommandId = state.activeCommandId,
                    activeAction = state.activeAction,
                    installedAppCount = appCount,
                    androidSdk = Build.VERSION.SDK_INT,
                    deviceModel = model,
                    revokedAt = if (enabled && running) null else (AtaxAccessibilityService.lastRevokedAt() ?: state.accessibilityRevokedAt),
                ),
            )
        }
    }

    fun enqueueCommand(command: AndroidAutomationCommandEvent) {
        executor.execute {
            handleCommandSync(command)
        }
    }

    private fun handleCommandSync(command: AndroidAutomationCommandEvent) {
        val workerId = workerIdProvider().trim()
        when (val decision = guard.evaluate(command, workerId)) {
            is AndroidAutomationGuard.ValidationDecision.Duplicate -> {
                onActivityLog("Skipped duplicate command ${command.commandId}: ${decision.reason}")
                return
            }
            is AndroidAutomationGuard.ValidationDecision.Rejected -> {
                val status = if (decision.expired) AndroidCommandStatuses.EXPIRED else AndroidCommandStatuses.FAILED
                postResult(command.commandId, status, null, decision.errorCode, decision.errorMessage)
                recordActivity(command, status, decision.errorMessage, decision.errorCode, decision.errorMessage)
                return
            }
            is AndroidAutomationGuard.ValidationDecision.Accepted -> {
                executeValidatedCommand(command, decision)
            }
        }
    }

    private fun executeValidatedCommand(
        command: AndroidAutomationCommandEvent,
        decision: AndroidAutomationGuard.ValidationDecision.Accepted,
    ) {
        val action = decision.action

        if (stoppedByUser.get() && action != AndroidAutomationActions.ACCESSIBILITY_STATUS) {
            val msg = "Automation is currently paused by the device user."
            postResult(command.commandId, AndroidCommandStatuses.CANCELLED, null, "AUTOMATION_STOPPED_BY_USER", msg)
            recordActivity(command, AndroidCommandStatuses.CANCELLED, msg, "AUTOMATION_STOPPED_BY_USER", msg)
            return
        }

        setActiveOperation(command.commandId, action, "Running $action…")
        postResult(command.commandId, AndroidCommandStatuses.RUNNING, null, null, null)

        try {
            if (decision.needsUserConfirmation) {
                val approved = requestUserConfirmation(command, decision.confirmationReason ?: "Confirm sensitive action")
                if (!approved) {
                    val msg = "User denied or timed out confirming sensitive action '$action'."
                    postResult(command.commandId, AndroidCommandStatuses.CANCELLED, null, "USER_DENIED_CONFIRMATION", msg)
                    recordActivity(command, AndroidCommandStatuses.CANCELLED, msg, "USER_DENIED_CONFIRMATION", msg)
                    return
                }
            }

            when (action) {
                AndroidAutomationActions.LIST_APPS -> executeListApps(command)
                AndroidAutomationActions.LAUNCH_APP -> executeLaunchApp(command)
                AndroidAutomationActions.OPEN_URL -> executeOpenUrl(command)
                AndroidAutomationActions.ACCESSIBILITY_STATUS -> executeAccessibilityStatus(command)
                in AndroidAutomationActions.ACCESSIBILITY_ACTIONS -> executeAccessibilityAction(command, action)
                else -> {
                    postResult(command.commandId, AndroidCommandStatuses.FAILED, null, "UNSUPPORTED_ACTION", "Unsupported action '$action'")
                    recordActivity(command, AndroidCommandStatuses.FAILED, "Unsupported action '$action'", "UNSUPPORTED_ACTION", null)
                }
            }
        } catch (err: Exception) {
            val msg = err.message ?: err.javaClass.simpleName
            postResult(command.commandId, AndroidCommandStatuses.FAILED, null, "EXECUTION_ERROR", msg)
            recordActivity(command, AndroidCommandStatuses.FAILED, "Failed: $msg", "EXECUTION_ERROR", msg)
        } finally {
            setActiveOperation(null, null, null)
            reportCapabilitiesSync()
        }
    }

    private fun executeListApps(command: AndroidAutomationCommandEvent) {
        val query = command.argString("query").orEmpty()
        val limit = command.args["limit"]?.jsonPrimitive?.intOrNull ?: 50
        val offset = command.args["offset"]?.jsonPrimitive?.intOrNull ?: 0
        val includeSystem = command.args["includeSystem"]?.jsonPrimitive?.booleanOrNull ?: true

        val inventory = catalog.listLaunchableApps(
            workerId = workerIdProvider(),
            offset = offset,
            limit = limit,
            query = query,
            includeSystem = includeSystem,
        )
        _uiState.update { it.copy(installedAppCount = inventory.totalCount) }
        val resultJson = ATAX_JSON.encodeToJsonElement(AndroidAppInventoryResponse.serializer(), inventory)
        val summary = "Discovered ${inventory.apps.size} of ${inventory.totalCount} launchable apps"
        postResult(command.commandId, AndroidCommandStatuses.SUCCEEDED, resultJson, null, null)
        recordActivity(command, AndroidCommandStatuses.SUCCEEDED, summary)
    }

    private fun executeLaunchApp(command: AndroidAutomationCommandEvent) {
        val pkg = command.argString("packageName") ?: command.packageName?.trim().orEmpty()
        val resolution = catalog.resolveLaunch(pkg)

        if (resolution.status != AndroidAppCatalog.LaunchabilityStatus.LAUNCHABLE || resolution.intent == null) {
            val errCode = when (resolution.status) {
                AndroidAppCatalog.LaunchabilityStatus.NOT_INSTALLED -> "APP_NOT_INSTALLED"
                AndroidAppCatalog.LaunchabilityStatus.DISABLED -> "APP_DISABLED"
                AndroidAppCatalog.LaunchabilityStatus.NOT_LAUNCHABLE -> "APP_NOT_LAUNCHABLE"
                AndroidAppCatalog.LaunchabilityStatus.LAUNCHABLE -> "LAUNCH_FAILED"
            }
            val resultJson = buildJsonObject {
                put("packageName", pkg)
                put("launchable", false)
                put("reason", resolution.detail)
            }
            postResult(command.commandId, AndroidCommandStatuses.FAILED, resultJson, errCode, resolution.detail)
            recordActivity(command, AndroidCommandStatuses.FAILED, resolution.detail, errCode, resolution.detail)
            return
        }

        val label = resolution.label ?: pkg
        if (isAppInForeground()) {
            val launched = runCatching {
                appContext.startActivity(resolution.intent)
            }
            if (launched.isSuccess) {
                val resultJson = buildJsonObject {
                    put("packageName", pkg)
                    put("label", label)
                    put("launched", true)
                    put("method", "foreground_start_activity")
                }
                postResult(command.commandId, AndroidCommandStatuses.SUCCEEDED, resultJson, null, null)
                recordActivity(command, AndroidCommandStatuses.SUCCEEDED, "Launched $label ($pkg)")
                return
            }
        }

        // Android 10+ background Activity launch restrictions apply: surface notification action instead of claiming success.
        val notificationPosted = postActionNotification(
            notificationId = 4500 + (command.commandId.hashCode() and 0x3FF),
            title = "Open $label",
            text = "ATAX requested launching $label ($pkg). Tap to open.",
            actionIntent = resolution.intent,
        )
        val resultJson = buildJsonObject {
            put("packageName", pkg)
            put("label", label)
            put("launched", false)
            put("notificationPosted", notificationPosted)
            put("method", "notification_user_action")
        }
        val msg = "Android background launch restriction: posted notification for user to open $label."
        postResult(
            command.commandId,
            AndroidCommandStatuses.REQUIRES_USER_ACTION,
            resultJson,
            "BACKGROUND_LAUNCH_RESTRICTED",
            msg,
        )
        recordActivity(command, AndroidCommandStatuses.REQUIRES_USER_ACTION, msg, "BACKGROUND_LAUNCH_RESTRICTED", msg)
    }

    private fun executeOpenUrl(command: AndroidAutomationCommandEvent) {
        val rawUrl = command.argString("url") ?: command.url.orEmpty()
        val checked = SafeUrlValidator.validateHttpsUrl(rawUrl)
        if (!checked.valid || checked.normalizedUrl == null) {
            val err = checked.error ?: "Invalid HTTPS URL"
            postResult(command.commandId, AndroidCommandStatuses.FAILED, null, "INVALID_URL", err)
            recordActivity(command, AndroidCommandStatuses.FAILED, err, "INVALID_URL", err)
            return
        }

        val safeUrl = checked.normalizedUrl
        val browserIntent = Intent(Intent.ACTION_VIEW, Uri.parse(safeUrl)).apply {
            addCategory(Intent.CATEGORY_BROWSABLE)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val resolved = browserIntent.resolveActivity(appContext.packageManager)
        if (resolved == null) {
            val err = "No browser application is available to open HTTPS URLs on this device."
            postResult(command.commandId, AndroidCommandStatuses.FAILED, null, "NO_BROWSER_AVAILABLE", err)
            recordActivity(command, AndroidCommandStatuses.FAILED, err, "NO_BROWSER_AVAILABLE", err)
            return
        }

        if (isAppInForeground()) {
            val opened = runCatching { appContext.startActivity(browserIntent) }
            if (opened.isSuccess) {
                val resultJson = buildJsonObject {
                    put("url", safeUrl)
                    put("opened", true)
                    put("browserPackage", resolved.packageName)
                    put("method", "foreground_browser_intent")
                }
                postResult(command.commandId, AndroidCommandStatuses.SUCCEEDED, resultJson, null, null)
                recordActivity(command, AndroidCommandStatuses.SUCCEEDED, "Opened $safeUrl")
                return
            }
        }

        val notificationPosted = postActionNotification(
            notificationId = 4900 + (command.commandId.hashCode() and 0x3FF),
            title = "Open HTTPS Link",
            text = "Tap to open $safeUrl in your browser.",
            actionIntent = browserIntent,
        )
        val resultJson = buildJsonObject {
            put("url", safeUrl)
            put("opened", false)
            put("browserPackage", resolved.packageName)
            put("notificationPosted", notificationPosted)
            put("method", "notification_user_action")
        }
        val msg = "Android background launch restriction: posted notification to open $safeUrl."
        postResult(
            command.commandId,
            AndroidCommandStatuses.REQUIRES_USER_ACTION,
            resultJson,
            "BACKGROUND_LAUNCH_RESTRICTED",
            msg,
        )
        recordActivity(command, AndroidCommandStatuses.REQUIRES_USER_ACTION, msg, "BACKGROUND_LAUNCH_RESTRICTED", msg)
    }

    private fun executeAccessibilityStatus(command: AndroidAutomationCommandEvent) {
        refreshLocalStatus()
        val enabled = AtaxAccessibilityService.isEnabledInSettings(appContext)
        val running = AtaxAccessibilityService.isServiceRunning()
        val revokedAt = if (enabled && running) null else AtaxAccessibilityService.lastRevokedAt()
        val resultJson = buildJsonObject {
            put("accessibilityEnabled", enabled)
            put("accessibilityServiceRunning", running)
            put("automationStoppedByUser", stoppedByUser.get())
            put("foregroundActive", isAppInForeground())
            if (revokedAt != null) put("revokedAt", revokedAt)
            put("observedAt", Instant.now().toString())
        }
        val summary = when {
            enabled && running -> "Accessibility enabled & running"
            enabled -> "Accessibility enabled in settings (service starting)"
            else -> "Accessibility disabled (requires user opt-in in Android Settings)"
        }
        postResult(command.commandId, AndroidCommandStatuses.SUCCEEDED, resultJson, null, null)
        recordActivity(command, AndroidCommandStatuses.SUCCEEDED, summary)
    }

    private fun executeAccessibilityAction(command: AndroidAutomationCommandEvent, action: String) {
        val enabled = AtaxAccessibilityService.isEnabledInSettings(appContext)
        val service = AtaxAccessibilityService.currentInstance()
        if (!enabled || service == null || !AtaxAccessibilityService.isServiceRunning()) {
            refreshLocalStatus()
            val revoked = AtaxAccessibilityService.lastRevokedAt() != null
            val code = if (revoked) "ACCESSIBILITY_REVOKED" else "ACCESSIBILITY_NOT_ENABLED"
            val msg = if (revoked) {
                "ATAX AccessibilityService was revoked by the user. Re-enable it in Android Accessibility Settings to run '$action'."
            } else {
                "ATAX AccessibilityService is not enabled. The user must manually enable it in Android Accessibility Settings."
            }
            postResult(command.commandId, AndroidCommandStatuses.FAILED, null, code, msg)
            recordActivity(command, AndroidCommandStatuses.FAILED, msg, code, msg)
            return
        }

        val outcome = service.executeAction(action, command.args)
        val resultJson = buildJsonObject {
            put("action", action)
            put("summary", outcome.summary)
            put("usedGestureFallback", outcome.usedGestureFallback)
            outcome.snapshot?.let { snap ->
                put("uiState", ATAX_JSON.encodeToJsonElement(UiWindowSnapshotDto.serializer(), snap))
            }
        }

        if (outcome.succeeded) {
            postResult(command.commandId, AndroidCommandStatuses.SUCCEEDED, resultJson, null, null)
            recordActivity(command, AndroidCommandStatuses.SUCCEEDED, outcome.summary)
        } else {
            postResult(
                command.commandId,
                AndroidCommandStatuses.FAILED,
                resultJson,
                outcome.errorCode ?: "ACCESSIBILITY_ACTION_FAILED",
                outcome.errorMessage ?: outcome.summary,
            )
            recordActivity(
                command,
                AndroidCommandStatuses.FAILED,
                outcome.summary,
                outcome.errorCode,
                outcome.errorMessage,
            )
        }
    }

    private fun requestUserConfirmation(command: AndroidAutomationCommandEvent, reason: String): Boolean {
        val future = CompletableFuture<Boolean>()
        pendingConfirmations[command.commandId] = future
        val summary = "${command.resolvedAction()} (${command.args})"
        _uiState.update {
            it.copy(
                pendingConfirmation = PendingConfirmationRequest(
                    commandId = command.commandId,
                    action = command.resolvedAction(),
                    requestedBy = command.requestedBy ?: "atax",
                    reason = reason,
                    summary = summary.take(180),
                    expiresAt = command.expiresAt,
                ),
            )
        }
        val openAppIntent = Intent(appContext, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        postActionNotification(
            notificationId = 5200 + (command.commandId.hashCode() and 0x3FF),
            title = "Confirm ATAX Automation Action",
            text = "$reason Open ATAX Worker to Approve or Deny.",
            actionIntent = openAppIntent,
        )
        val waitMs = command.timeoutMs.coerceIn(5_000L, 45_000L)
        val approved = runCatching { future.get(waitMs, TimeUnit.MILLISECONDS) }.getOrDefault(false)
        pendingConfirmations.remove(command.commandId)
        _uiState.update { prev ->
            if (prev.pendingConfirmation?.commandId == command.commandId) {
                prev.copy(pendingConfirmation = null)
            } else {
                prev
            }
        }
        return approved
    }

    private fun setActiveOperation(commandId: String?, action: String?, summary: String?) {
        _uiState.update {
            it.copy(
                activeCommandId = commandId,
                activeAction = action,
                activeSummary = summary,
            )
        }
    }

    private fun postResult(
        commandId: String,
        status: String,
        result: JsonElement?,
        errorCode: String?,
        errorMessage: String?,
    ) {
        val api = apiProvider() ?: return
        val workerId = workerIdProvider().trim()
        if (workerId.isEmpty()) return
        runCatching {
            api.reportAndroidCommandResult(
                commandId = commandId,
                request = AndroidAutomationResultRequest(
                    commandId = commandId,
                    workerId = workerId,
                    status = status,
                    result = result,
                    errorCode = errorCode,
                    errorMessage = errorMessage,
                ),
            )
        }.onFailure { err ->
            onActivityLog("Failed to report result for $commandId: ${err.message}")
        }
    }

    private fun recordActivity(
        command: AndroidAutomationCommandEvent,
        status: String,
        summary: String,
        errorCode: String? = null,
        errorMessage: String? = null,
    ) {
        val rec = AndroidAutomationActivityRecord(
            commandId = command.commandId,
            action = command.resolvedAction(),
            status = status,
            summary = summary,
            requestedBy = command.requestedBy ?: "atax",
            errorCode = errorCode,
            errorMessage = errorMessage,
            timestamp = Instant.now().toString(),
        )
        onActivityLog("[${rec.action}] ${rec.status}: $summary")
        _uiState.update { prev ->
            prev.copy(
                recentCommands = (listOf(rec) + prev.recentCommands).take(30),
                lastError = if (status == AndroidCommandStatuses.FAILED) errorMessage ?: summary else prev.lastError,
            )
        }
    }

    private fun isAppInForeground(): Boolean {
        val am = appContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return false
        val procs = am.runningAppProcesses ?: return false
        return procs.any {
            it.processName == appContext.packageName &&
                it.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
        }
    }

    private fun postActionNotification(
        notificationId: Int,
        title: String,
        text: String,
        actionIntent: Intent,
    ): Boolean {
        return runCatching {
            val mgr = appContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && mgr.getNotificationChannel(CHANNEL_AUTOMATION_ACTIONS) == null) {
                mgr.createNotificationChannel(
                    NotificationChannel(
                        CHANNEL_AUTOMATION_ACTIONS,
                        "ATAX Automation Actions",
                        NotificationManager.IMPORTANCE_HIGH,
                    ).apply {
                        description = "User-tap prompts for Android app launches, links, and sensitive automation confirmations."
                    },
                )
            }
            val pi = PendingIntent.getActivity(
                appContext,
                notificationId,
                actionIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val notif = NotificationCompat.Builder(appContext, CHANNEL_AUTOMATION_ACTIONS)
                .setSmallIcon(R.drawable.ic_worker_notify)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text))
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(pi)
                .build()
            mgr.notify(notificationId, notif)
            true
        }.getOrDefault(false)
    }

    companion object {
        private const val CHANNEL_AUTOMATION_ACTIONS = "atax_automation_actions"
    }
}
