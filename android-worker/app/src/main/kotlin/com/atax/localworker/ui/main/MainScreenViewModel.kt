package com.atax.localworker.ui.main

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import com.atax.localworker.config.WorkerConfig
import com.atax.localworker.config.WorkerConfigStore
import com.atax.localworker.model.AndroidAutomationUiState
import com.atax.localworker.model.DEFAULT_ATAX_FLEET_URLS
import com.atax.localworker.model.PairingState
import com.atax.localworker.model.PendingAppInstallState
import com.atax.localworker.model.RemoteMessageDto
import com.atax.localworker.model.WorkerSnapshot
import com.atax.localworker.service.WorkerServiceController
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

data class WorkerFormState(
    val workerId: String = "android-worker",
    val serverUrlsText: String = DEFAULT_ATAX_FLEET_URLS.joinToString(","),
    val token: String = "",
    val autoStartOnBoot: Boolean = false,
    val showToken: Boolean = false,
    val showManualTokenSection: Boolean = false,
    val statusBanner: String? = null,
    val statusIsError: Boolean = false,
    val testingConnection: Boolean = false,
    val ignoringBatteryOptimizations: Boolean = true,
    val selectedTab: Int = 0,
    val messageDraft: String = "",
    val sendingMessage: Boolean = false,
    val messageStatus: String? = null,
    val appSearchQuery: String = "",
    val automationBanner: String? = null,
)

class MainScreenViewModel(
    private val appContext: Context,
    private val configStore: WorkerConfigStore = WorkerConfigStore(appContext),
) : ViewModel() {

    val runtimeSnapshot: StateFlow<WorkerSnapshot> = WorkerServiceController.snapshot
    val pairingState: StateFlow<PairingState> = WorkerServiceController.pairingState
    val messages: StateFlow<List<RemoteMessageDto>> = WorkerServiceController.messages
    val pendingAppInstall: StateFlow<PendingAppInstallState?> = WorkerServiceController.pendingAppInstall
    val automationState: StateFlow<AndroidAutomationUiState> = WorkerServiceController.automationState

    private val _formState = MutableStateFlow(loadInitialFormState())
    val formState: StateFlow<WorkerFormState> = _formState.asStateFlow()

    private fun loadInitialFormState(): WorkerFormState {
        val loaded = configStore.load()
        return WorkerFormState(
            workerId = loaded.workerId,
            serverUrlsText = loaded.serverUrlsText,
            token = loaded.token,
            autoStartOnBoot = loaded.autoStartOnBoot,
            ignoringBatteryOptimizations = WorkerServiceController.isIgnoringBatteryOptimizations(appContext),
        )
    }

    fun onResumeRefresh() {
        val loaded = configStore.load()
        _formState.update { prev ->
            val tokenUpdated = loaded.token.isNotBlank() && loaded.token != prev.token
            prev.copy(
                token = if (tokenUpdated || prev.token.isBlank()) loaded.token else prev.token,
                serverUrlsText = if (tokenUpdated) loaded.serverUrlsText else prev.serverUrlsText,
                ignoringBatteryOptimizations = WorkerServiceController.isIgnoringBatteryOptimizations(appContext),
            )
        }
        WorkerServiceController.refreshAutomationState(appContext)
    }

    fun updateWorkerId(value: String) {
        _formState.update { it.copy(workerId = value, statusBanner = null, statusIsError = false) }
    }

    fun updateServerUrlsText(value: String) {
        _formState.update { it.copy(serverUrlsText = value, statusBanner = null, statusIsError = false) }
    }

    fun updateToken(value: String) {
        _formState.update { it.copy(token = value, statusBanner = null, statusIsError = false) }
    }

    fun updateAutoStartOnBoot(enabled: Boolean) {
        _formState.update { it.copy(autoStartOnBoot = enabled) }
        saveConfig(showBanner = false)
    }

    fun toggleShowToken() {
        _formState.update { it.copy(showToken = !it.showToken) }
    }

    fun toggleManualTokenSection() {
        _formState.update { it.copy(showManualTokenSection = !it.showManualTokenSection) }
    }

    fun saveConfig(showBanner: Boolean = true): WorkerConfig {
        val state = _formState.value
        val saved = configStore.save(
            workerId = state.workerId,
            serverUrlsText = state.serverUrlsText,
            token = state.token,
            autoStartOnBoot = state.autoStartOnBoot,
        )
        _formState.update {
            it.copy(
                workerId = saved.workerId,
                serverUrlsText = saved.serverUrlsText,
                token = saved.token,
                autoStartOnBoot = saved.autoStartOnBoot,
                statusBanner = if (showBanner) "Settings saved to encrypted storage." else it.statusBanner,
                statusIsError = false,
            )
        }
        return saved
    }

    fun testConnection() {
        val saved = saveConfig(showBanner = false)
        if (saved.token.isBlank()) {
            _formState.update {
                it.copy(
                    statusBanner = "Device is not paired yet — tap 'Pair & Start Automatically' first.",
                    statusIsError = true,
                )
            }
            return
        }
        _formState.update {
            it.copy(testingConnection = true, statusBanner = "Testing ATAX Worker fleet…", statusIsError = false)
        }
        WorkerServiceController.verifyConfigConnection(saved) { result ->
            result.fold(
                onSuccess = { fleet ->
                    _formState.update {
                        it.copy(
                            testingConnection = false,
                            statusBanner = "Verified token! Discovered ${fleet.fleetUrls.size} Worker(s): ${fleet.fleetUrls.joinToString(", ")}",
                            statusIsError = false,
                        )
                    }
                },
                onFailure = { err ->
                    _formState.update {
                        it.copy(
                            testingConnection = false,
                            statusBanner = "Connection test failed: ${err.message ?: "unknown error"}",
                            statusIsError = true,
                        )
                    }
                },
            )
        }
    }

    fun startOrPairWorker() {
        val saved = saveConfig(showBanner = false)
        _formState.update { it.copy(statusBanner = null, statusIsError = false) }
        if (saved.token.isBlank()) {
            WorkerServiceController.startPairingService(appContext)
        } else {
            WorkerServiceController.startForegroundWorker(appContext)
        }
    }

    fun rePairDevice() {
        saveConfig(showBanner = false)
        _formState.update { it.copy(statusBanner = null, statusIsError = false) }
        WorkerServiceController.requestGracefulStop(appContext)
        WorkerServiceController.startPairingService(appContext)
    }

    fun cancelPairing() {
        WorkerServiceController.cancelPairing()
        WorkerServiceController.requestForceStop(appContext)
    }

    fun gracefulStopWorker() {
        WorkerServiceController.requestGracefulStop(appContext)
    }

    fun forceStopWorker() {
        WorkerServiceController.requestForceStop(appContext)
    }

    fun clearLogs() {
        WorkerServiceController.clearLogs()
    }

    fun selectTab(index: Int) {
        _formState.update { it.copy(selectedTab = index) }
        if (index == 1) {
            refreshMessages()
        } else if (index == 2) {
            refreshAutomationState()
        }
    }

    fun refreshAutomationState() {
        WorkerServiceController.refreshAutomationState(appContext)
        _formState.update { it.copy(automationBanner = null) }
    }

    fun stopAutomation() {
        WorkerServiceController.stopAutomation(appContext)
        _formState.update { it.copy(automationBanner = "Automation paused. Incoming automation commands will be rejected until resumed.") }
    }

    fun resumeAutomation() {
        WorkerServiceController.resumeAutomation(appContext)
        _formState.update { it.copy(automationBanner = "Automation resumed.") }
    }

    fun approveConfirmation(commandId: String) {
        WorkerServiceController.resolvePendingConfirmation(appContext, commandId, approved = true)
    }

    fun denyConfirmation(commandId: String) {
        WorkerServiceController.resolvePendingConfirmation(appContext, commandId, approved = false)
    }

    fun updateAppSearchQuery(query: String) {
        _formState.update { it.copy(appSearchQuery = query) }
    }

    fun launchInstalledAppLocally(packageName: String) {
        val res = WorkerServiceController.launchInstalledAppLocally(appContext, packageName)
        res.fold(
            onSuccess = { msg -> _formState.update { it.copy(automationBanner = msg) } },
            onFailure = { err -> _formState.update { it.copy(automationBanner = "Launch failed: ${err.message ?: "unknown error"}") } },
        )
    }

    fun updateMessageDraft(text: String) {
        _formState.update { it.copy(messageDraft = text, messageStatus = null) }
    }

    fun refreshMessages() {
        WorkerServiceController.refreshMessages(appContext) { res ->
            res.onFailure { err ->
                _formState.update { it.copy(messageStatus = "Sync failed: ${err.message ?: "unknown error"}") }
            }
        }
    }

    fun sendMessageReply() {
        val draft = _formState.value.messageDraft.trim()
        if (draft.isEmpty()) return
        _formState.update { it.copy(sendingMessage = true, messageStatus = null) }
        WorkerServiceController.sendMessage(appContext, draft) { res ->
            res.fold(
                onSuccess = {
                    _formState.update { it.copy(sendingMessage = false, messageDraft = "", messageStatus = null) }
                },
                onFailure = { err ->
                    _formState.update {
                        it.copy(
                            sendingMessage = false,
                            messageStatus = err.message ?: "Failed to send message.",
                        )
                    }
                },
            )
        }
    }

    fun installPendingApp() {
        WorkerServiceController.launchPendingAppInstall(appContext)
    }

    fun dismissPendingAppInstall() {
        WorkerServiceController.dismissPendingAppInstall()
    }

    class Factory(private val context: Context) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T {
            return MainScreenViewModel(context.applicationContext) as T
        }
    }
}
