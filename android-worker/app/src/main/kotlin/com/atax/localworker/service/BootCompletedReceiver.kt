package com.atax.localworker.service

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.atax.localworker.config.WorkerConfigStore

class BootCompletedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_MY_PACKAGE_REPLACED) {
            return
        }
        val config = WorkerConfigStore(context).load()
        if (config.autoStartOnBoot && config.token.isNotBlank()) {
            WorkerServiceController.startForegroundWorker(context)
        }
    }
}
