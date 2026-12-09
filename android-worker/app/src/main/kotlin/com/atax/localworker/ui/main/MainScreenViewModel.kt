package com.atax.localworker.ui.main

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import com.atax.localworker.config.WorkerConfig
import com.atax.localworker.config.WorkerConfigStore
import com.atax.localworker.model.DEFAULT_ATAX_FLEET_URLS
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
    val statusBanner: String? = null,
    val statusIsError: Boolean = false,
    val testingConnection: Boolean = false,
    val ignoringBatteryOptimizations: Boolean = true,
)

class MainScreenViewModel(
    private val appContext: Context,
    private val configStore: WorkerConfigStore = WorkerConfigStore(appContext),
) : ViewModel() {

    val runtimeSnapshot: StateFlow<WorkerSnapshot> = WorkerServiceController.snapshot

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

    fun refreshBatteryStatus() {
        _formState.update {
            it.copy(ignoringBatteryOptimizations = WorkerServiceController.isIgnoringBatteryOptimizations(appContext))
        }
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
                    statusBanner = "Enter ATAX Worker Token before testing fleet connectivity.",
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

    fun startWorker() {
        val saved = saveConfig(showBanner = false)
        if (saved.token.isBlank()) {
            _formState.update {
                it.copy(
                    statusBanner = "Please paste ATAX_WORKER_TOKEN before starting the worker.",
                    statusIsError = true,
                )
            }
            return
        }
        _formState.update { it.copy(statusBanner = null, statusIsError = false) }
        WorkerServiceController.startForegroundWorker(appContext)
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

    class Factory(private val context: Context) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T {
            return MainScreenViewModel(context.applicationContext) as T
        }
    }
}
