package com.atax.localworker.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import com.atax.localworker.MainActivity
import com.atax.localworker.R
import com.atax.localworker.config.WorkerConfigStore
import com.atax.localworker.model.WorkerRuntimeStatus
import com.atax.localworker.model.AndroidAutomationUiState
import com.atax.localworker.model.WorkerSnapshot
import com.atax.localworker.worker.WorkerRuntimeCoordinator
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

class AtaxWorkerService : Service() {

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var notificationJob: Job? = null
    private var coordinator: WorkerRuntimeCoordinator? = null
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP_AUTOMATION -> {
                WorkerServiceController.stopAutomation(this)
                return START_STICKY
            }
            ACTION_GRACEFUL_STOP -> {
                WorkerServiceController.cancelPairing()
                val active = coordinator
                if (active != null) {
                    active.requestGracefulStop()
                } else {
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                }
                return START_NOT_STICKY
            }
            ACTION_FORCE_STOP -> {
                WorkerServiceController.cancelPairing()
                coordinator?.requestForceStop() ?: run {
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                }
                return START_NOT_STICKY
            }
            ACTION_PAIR -> {
                val config = WorkerConfigStore(this).load()
                val pairingSnapshot = WorkerSnapshot(
                    status = WorkerRuntimeStatus.STARTING,
                    workerId = config.workerId,
                    fleetUrls = config.serverUrls,
                )
                startForegroundCompat(buildNotification(pairingSnapshot))
                acquireWakeLock()
                WorkerServiceController.startAutomaticPairing(
                    context = this,
                    config = config,
                    onFinished = { paired ->
                        serviceScope.launch {
                            if (paired) {
                                launchCoordinator(WorkerConfigStore(this@AtaxWorkerService).load())
                            } else {
                                releaseWakeLock()
                                stopForeground(STOP_FOREGROUND_REMOVE)
                                stopSelf()
                            }
                        }
                    },
                )
                return START_NOT_STICKY
            }
        }

        val config = WorkerConfigStore(this).load()
        if (config.token.isBlank()) {
            stopSelf()
            return START_NOT_STICKY
        }

        val initialSnapshot = WorkerSnapshot(
            status = WorkerRuntimeStatus.STARTING,
            workerId = config.workerId,
            fleetUrls = config.serverUrls,
        )
        startForegroundCompat(buildNotification(initialSnapshot))
        acquireWakeLock()
        launchCoordinator(config)
        return START_STICKY
    }

    private fun launchCoordinator(config: com.atax.localworker.config.WorkerConfig) {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        mgr.notify(
            NOTIFICATION_ID,
            buildNotification(
                WorkerSnapshot(
                    status = WorkerRuntimeStatus.STARTING,
                    workerId = config.workerId,
                    fleetUrls = config.serverUrls,
                ),
            ),
        )

        val activeCoord = WorkerServiceController.createOrGetCoordinator(this) {
            serviceScope.launch {
                releaseWakeLock()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            }
        }
        coordinator = activeCoord

        notificationJob?.cancel()
        notificationJob = serviceScope.launch {
            combine(activeCoord.snapshot, WorkerServiceController.automationState) { snap, auto ->
                snap to auto
            }.collectLatest { (snap, auto) ->
                mgr.notify(NOTIFICATION_ID, buildNotification(snap, auto))
            }
        }

        activeCoord.start()
    }

    override fun onDestroy() {
        notificationJob?.cancel()
        releaseWakeLock()
        WorkerServiceController.releaseCoordinator()
        serviceScope.cancel()
        super.onDestroy()
    }

    private fun startForegroundCompat(notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun buildNotification(
        snapshot: WorkerSnapshot,
        automation: AndroidAutomationUiState = WorkerServiceController.automationState.value,
    ): Notification {
        val openAppIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, AtaxWorkerService::class.java).apply { action = ACTION_GRACEFUL_STOP },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val stopAutomationIntent = PendingIntent.getService(
            this,
            2,
            Intent(this, AtaxWorkerService::class.java).apply { action = ACTION_STOP_AUTOMATION },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val baseStatus = when (snapshot.status) {
            WorkerRuntimeStatus.RUNNING_JOB ->
                "Running ${snapshot.currentRepoName ?: snapshot.currentJobId ?: "job"}${snapshot.currentStepName?.let { " · $it" } ?: ""}"
            WorkerRuntimeStatus.DRAINING ->
                "Draining active task cleanly before stopping…"
            WorkerRuntimeStatus.CONNECTED_IDLE ->
                "Listening via Realtime SSE (${snapshot.activeServerUrl ?: "connected"})"
            else -> snapshot.status.label
        }
        val automationSuffix = when {
            automation.activeAction != null ->
                "Automation active: ${automation.activeAction}"
            automation.automationStoppedByUser ->
                "Automation paused by user"
            automation.accessibilityEnabled && automation.accessibilityServiceRunning ->
                "Accessibility automation enabled"
            else -> null
        }
        val subtitle = listOfNotNull(baseStatus, automationSuffix).joinToString(" · ")

        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_worker_notify)
            .setContentTitle("ATAX Worker · ${snapshot.workerId.ifBlank { "Android" }}")
            .setContentText(subtitle)
            .setStyle(NotificationCompat.BigTextStyle().bigText(subtitle))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openAppIntent)
            .addAction(0, "Graceful Stop", stopIntent)
        if ((automation.accessibilityEnabled || automation.activeAction != null) && !automation.automationStoppedByUser) {
            builder.addAction(0, "Stop Automation", stopAutomationIntent)
        }
        return builder.build()
    }

    private fun createNotificationChannel() {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val channel = NotificationChannel(
            CHANNEL_ID,
            "ATAX Local Worker",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Keeps the ATAX phone worker connected via zero-polling Realtime events."
            setShowBadge(false)
        }
        mgr.createNotificationChannel(channel)
    }

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ATAXWorker::ServiceWakeLock").apply {
            setReferenceCounted(false)
            acquire(24 * 60 * 60 * 1000L)
        }
    }

    private fun releaseWakeLock() {
        runCatching {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        }
        wakeLock = null
    }

    companion object {
        const val ACTION_START = "com.atax.localworker.action.START"
        const val ACTION_PAIR = "com.atax.localworker.action.PAIR"
        const val ACTION_GRACEFUL_STOP = "com.atax.localworker.action.GRACEFUL_STOP"
        const val ACTION_FORCE_STOP = "com.atax.localworker.action.FORCE_STOP"
        const val ACTION_STOP_AUTOMATION = "com.atax.localworker.action.STOP_AUTOMATION"
        private const val CHANNEL_ID = "atax_worker_channel"
        private const val NOTIFICATION_ID = 4201
    }
}
