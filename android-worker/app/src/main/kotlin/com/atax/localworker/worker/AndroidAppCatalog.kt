package com.atax.localworker.worker

import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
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

    enum class LaunchabilityStatus {
        LAUNCHABLE,
        NOT_INSTALLED,
        DISABLED,
        NOT_LAUNCHABLE,
    }

    data class LaunchResolution(
        val status: LaunchabilityStatus,
        val intent: Intent? = null,
        val label: String? = null,
        val detail: String = "",
    )

    fun listLaunchableApps(
        workerId: String,
        offset: Int = 0,
        limit: Int = DEFAULT_PAGE_SIZE,
        query: String = "",
        includeSystem: Boolean = true,
    ): AndroidAppInventoryResponse {
        val entries = queryLaunchableApps()
        return filterAndPaginate(
            apps = entries,
            workerId = workerId,
            query = query,
            offset = offset,
            limit = limit,
            includeSystem = includeSystem,
            observedAt = java.time.Instant.now().toString(),
        )
    }

    fun countLaunchableApps(): Int = queryLaunchableApps().size

    /**
     * Validates that the requested package is installed, enabled, and launchable,
     * returning a structured resolution rather than silently failing or guessing.
     */
    fun resolveLaunch(packageName: String): LaunchResolution {
        val normalized = packageName.trim()
        if (normalized.isEmpty()) {
            return LaunchResolution(
                status = LaunchabilityStatus.NOT_INSTALLED,
                detail = "Package name is empty",
            )
        }

        val appInfo = runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                packageManager.getApplicationInfo(
                    normalized,
                    PackageManager.ApplicationInfoFlags.of(0L),
                )
            } else {
                @Suppress("DEPRECATION")
                packageManager.getApplicationInfo(normalized, 0)
            }
        }.getOrNull()

        if (appInfo == null) {
            return LaunchResolution(
                status = LaunchabilityStatus.NOT_INSTALLED,
                detail = "Application '$normalized' is not installed or not visible to launcher queries",
            )
        }

        val label = runCatching { packageManager.getApplicationLabel(appInfo).toString() }
            .getOrNull()
            ?.takeIf { it.isNotBlank() }
            ?: normalized

        if (!appInfo.enabled) {
            return LaunchResolution(
                status = LaunchabilityStatus.DISABLED,
                label = label,
                detail = "Application '$label' ($normalized) is disabled on this device",
            )
        }

        val launchIntent = packageManager.getLaunchIntentForPackage(normalized)?.apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        if (launchIntent == null) {
            return LaunchResolution(
                status = LaunchabilityStatus.NOT_LAUNCHABLE,
                label = label,
                detail = "Application '$label' ($normalized) has no launchable launcher Activity",
            )
        }

        return LaunchResolution(
            status = LaunchabilityStatus.LAUNCHABLE,
            intent = launchIntent,
            label = label,
            detail = "Resolved launch intent for '$label' ($normalized)",
        )
    }

    /**
     * Resolve a launch intent only for a package present in the current
     * launcher-app inventory.
     */
    fun buildLaunchIntent(packageName: String): Intent? = resolveLaunch(packageName).intent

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
            val version = runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    packageManager.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0L))
                } else {
                    @Suppress("DEPRECATION")
                    packageManager.getPackageInfo(packageName, 0)
                }
            }.getOrNull()
            val isSystem = (activityInfo.applicationInfo?.flags ?: 0) and ApplicationInfo.FLAG_SYSTEM != 0

            AndroidInstalledAppDto(
                packageName = packageName,
                label = label,
                versionName = version?.versionName,
                versionCode = version?.let {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) it.longVersionCode
                    else @Suppress("DEPRECATION") it.versionCode.toLong()
                },
                launchable = true,
                isSystemApp = isSystem,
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
        const val MAX_PAGE_SIZE = 200

        /**
         * Pure-JVM deterministic deduplication, filtering, sorting, and bounded pagination.
         */
        fun filterAndPaginate(
            apps: List<AndroidInstalledAppDto>,
            workerId: String,
            query: String = "",
            offset: Int = 0,
            limit: Int = DEFAULT_PAGE_SIZE,
            includeSystem: Boolean = true,
            observedAt: String? = null,
        ): AndroidAppInventoryResponse {
            val safeOffset = offset.coerceAtLeast(0)
            val safeLimit = limit.coerceIn(1, MAX_PAGE_SIZE)
            val cleanQuery = query.trim().lowercase()

            val filtered = apps
                .distinctBy { it.packageName }
                .filter { app -> includeSystem || !app.isSystemApp }
                .filter { app ->
                    cleanQuery.isEmpty() ||
                        app.label.lowercase().contains(cleanQuery) ||
                        app.packageName.lowercase().contains(cleanQuery)
                }
                .sortedWith(compareBy<AndroidInstalledAppDto>({ it.label.lowercase() }, { it.packageName }))

            val page = filtered.drop(safeOffset).take(safeLimit)
            return AndroidAppInventoryResponse(
                ok = true,
                workerId = workerId,
                observedAt = observedAt,
                query = query.trim(),
                totalCount = filtered.size,
                offset = safeOffset,
                limit = safeLimit,
                hasMore = safeOffset + page.size < filtered.size,
                apps = page,
            )
        }
    }
}
