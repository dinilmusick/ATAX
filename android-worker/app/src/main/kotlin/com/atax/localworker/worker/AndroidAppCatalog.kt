package com.atax.localworker.worker

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ResolveInfo
import android.os.Build
import com.atax.localworker.model.AndroidAppInventoryResponse
import com.atax.localworker.model.AndroidInstalledAppDto

/**
 * Enumerates only apps exposed through the standard Android launcher contract.
 *
 * This deliberately avoids QUERY_ALL_PACKAGES. The app must still be visible
 * to PackageManager under the manifest's launcher-intent <queries> declaration.
 */
class AndroidAppCatalog(context: Context) {
    private val appContext = context.applicationContext
    private val packageManager = appContext.packageManager

    fun listLaunchableApps(
        workerId: String,
        offset: Int = 0,
        limit: Int = DEFAULT_PAGE_SIZE,
    ): AndroidAppInventoryResponse {
        val safeOffset = offset.coerceAtLeast(0)
        val safeLimit = limit.coerceIn(1, MAX_PAGE_SIZE)
        val entries = queryLaunchableApps()
        val page = entries.drop(safeOffset).take(safeLimit)

        return AndroidAppInventoryResponse(
            workerId = workerId,
            observedAt = java.time.Instant.now().toString(),
            totalCount = entries.size,
            offset = safeOffset,
            limit = safeLimit,
            apps = page,
        )
    }

    /**
     * Resolve a launch intent only for a package present in the current
     * launcher-app inventory. The caller is responsible for launching it from
     * a foreground Activity or surfacing a user-tap notification action when
     * Android background-activity launch restrictions apply.
     */
    fun buildLaunchIntent(packageName: String): Intent? {
        val normalized = packageName.trim()
        if (normalized.isEmpty()) return null
        val isLaunchable = queryLaunchableApps().any { it.packageName == normalized }
        if (!isLaunchable) return null

        return packageManager.getLaunchIntentForPackage(normalized)?.apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
    }

    private fun queryLaunchableApps(): List<AndroidInstalledAppDto> {
        val launcherIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val resolved = queryIntentActivities(launcherIntent)

        return resolved.mapNotNull { info ->
            val activityInfo = info.activityInfo ?: return@mapNotNull null
            val packageName = activityInfo.packageName?.takeIf { it.isNotBlank() }
                ?: return@mapNotNull null
            val label = runCatching { info.loadLabel(packageManager)?.toString() }
                .getOrNull()
                ?.takeIf { it.isNotBlank() }
                ?: packageName
            val version = runCatching { packageManager.getPackageInfo(packageName, 0) }.getOrNull()

            AndroidInstalledAppDto(
                packageName = packageName,
                label = label,
                versionName = version?.versionName,
                versionCode = version?.let {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) it.longVersionCode
                    else @Suppress("DEPRECATION") it.versionCode.toLong()
                },
                launchable = true,
            )
        }
            .distinctBy { it.packageName }
            .sortedWith(compareBy<AndroidInstalledAppDto>({ it.label.lowercase() }, { it.packageName }))
    }

    @Suppress("DEPRECATION")
    private fun queryIntentActivities(intent: Intent): List<ResolveInfo> {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            packageManager.queryIntentActivities(
                intent,
                PackageManager.ResolveInfoFlags.of(0L),
            )
        } else {
            packageManager.queryIntentActivities(intent, 0)
        }
    }

    companion object {
        const val DEFAULT_PAGE_SIZE = 100
        const val MAX_PAGE_SIZE = 250
    }
}
