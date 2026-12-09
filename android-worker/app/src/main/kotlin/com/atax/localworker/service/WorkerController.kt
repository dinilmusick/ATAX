package com.atax.localworker.service

import android.content.Context
import android.content.Intent
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import androidx.core.content.ContextCompat
import com.atax.localworker.config.WorkerConfig
import com.atax.localworker.config.WorkerConfigStore
import com.atax.localworker.model.DEFAULT_ATAX_FLEET_URLS
import com.atax.localworker.model.FleetResponse
import com.atax.localworker.model.WorkerRuntimeStatus
import com.atax.localworker.model.WorkerSnapshot
import com.atax.localworker.network.OkHttpAtaxWorkerApiClient
import com.atax.localworker.worker.DeviceRuntimeProfile
import com.atax.localworker.worker.JobRunner
import com.atax.localworker.worker.WorkerRuntimeCoordinator
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.util.concurrent.Executors

object WorkerServiceController {
    private val _snapshot = MutableStateFlow(WorkerSnapshot())
    val snapshot: StateFlow<WorkerSnapshot> = _snapshot.asStateFlow()

    @Volatile
    private var coordinator: WorkerRuntimeCoordinator? = null
    private val testExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "atax-conn-test").apply { isDaemon = true }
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
