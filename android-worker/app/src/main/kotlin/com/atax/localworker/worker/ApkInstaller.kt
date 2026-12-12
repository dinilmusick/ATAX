package com.atax.localworker.worker

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.atax.localworker.model.AndroidAppInstallEvent
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

object ApkInstaller {
    private const val APK_MIME_TYPE = "application/vnd.android.package-archive"
    private const val MAX_APK_BYTES = 250L * 1024L * 1024L // 250 MB safety cap

    private val downloadClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    fun apkCacheDir(context: Context): File =
        File(context.applicationContext.cacheDir, "atax-apks").apply { mkdirs() }

    fun canRequestPackageInstalls(context: Context): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.applicationContext.packageManager.canRequestPackageInstalls()
        } else {
            true
        }

    fun buildManageUnknownSourcesIntent(context: Context): Intent =
        Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${context.packageName}"),
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    fun downloadAndVerifyApk(context: Context, event: AndroidAppInstallEvent): File {
        val url = event.apkUrl.trim()
        require(url.startsWith("https://")) { "Only HTTPS APK URLs are allowed" }

        val dir = apkCacheDir(context)
        // Keep cache tidy by removing stale downloaded APKs older than 24h
        val cutoff = System.currentTimeMillis() - 24L * 60L * 60L * 1000L
        dir.listFiles()?.forEach { f ->
            if (f.isFile && f.lastModified() < cutoff) {
                runCatching { f.delete() }
            }
        }

        val safeName = event.installId.replace(Regex("[^a-zA-Z0-9._-]+"), "_").ifBlank { "atax-app" }
        val target = File(dir, "$safeName.apk")
        val tmp = File(dir, "$safeName.apk.part")

        val request = Request.Builder().url(url).get().build()
        downloadClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                throw IllegalStateException("APK download failed with HTTP ${response.code}")
            }
            val body = response.body ?: throw IllegalStateException("Empty APK response body")
            val digest = MessageDigest.getInstance("SHA-256")
            var totalBytes = 0L

            body.byteStream().use { input ->
                FileOutputStream(tmp).use { output ->
                    val buffer = ByteArray(16 * 1024)
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        totalBytes += read
                        if (totalBytes > MAX_APK_BYTES) {
                            throw IllegalStateException("APK exceeds maximum allowed size (250 MB)")
                        }
                        digest.update(buffer, 0, read)
                        output.write(buffer, 0, read)
                    }
                }
            }

            val expectedSha = event.sha256?.trim()?.lowercase().orEmpty()
            if (expectedSha.isNotEmpty()) {
                val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
                if (actualSha != expectedSha) {
                    runCatching { tmp.delete() }
                    throw IllegalStateException("APK SHA-256 mismatch (expected $expectedSha, got $actualSha)")
                }
            }
        }

        if (target.exists()) target.delete()
        if (!tmp.renameTo(target)) {
            tmp.copyTo(target, overwrite = true)
            tmp.delete()
        }
        return target
    }

    fun buildInstallIntent(context: Context, apkFile: File): Intent {
        val authority = "${context.applicationContext.packageName}.fileprovider"
        val contentUri = FileProvider.getUriForFile(context.applicationContext, authority, apkFile)
        return Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(contentUri, APK_MIME_TYPE)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }

    fun launchSystemInstaller(context: Context, apkFile: File): Boolean {
        val appCtx = context.applicationContext
        if (!canRequestPackageInstalls(appCtx)) {
            appCtx.startActivity(buildManageUnknownSourcesIntent(appCtx))
            return false
        }
        appCtx.startActivity(buildInstallIntent(appCtx, apkFile))
        return true
    }
}
