package com.atax.localworker.worker

import kotlinx.serialization.Serializable
import java.net.URI
import java.util.concurrent.ConcurrentHashMap

@Serializable
data class AndroidBrowserCapabilities(
    val platform: String = "android",
    val engines: List<String> = listOf("webview", "chrome"),
    val headful: Boolean = true,
    val persistentProfile: Boolean = true,
    val liveView: Boolean = true,
    val inputControl: Boolean = true,
    val downloads: Boolean = false,
    val maxConcurrentSessions: Int = 2,
    val labels: List<String> = listOf("os:android", "engine:webview", "atax-remote"),
)

@Serializable
data class AndroidBrowserHeartbeat(
    val workerId: String,
    val capabilities: AndroidBrowserCapabilities,
    val online: Boolean,
    val activeSessions: Int,
    val observedAtEpochMs: Long,
)

@Serializable
data class AndroidBrowserSessionState(
    val sessionId: String,
    val providerSessionId: String,
    val leaseEpoch: Int,
    val url: String,
    val title: String = "New Tab",
    val pausedForUser: Boolean = false,
)

@Serializable
data class AndroidBrowserCommandResult(
    val commandId: String,
    val sessionId: String,
    val leaseEpoch: Int,
    val ok: Boolean,
    val url: String? = null,
    val error: String? = null,
)

/**
 * Provider-neutral Android browser runtime bridge advertising WebView/Chrome capabilities,
 * enforcing SSRF URL validation, fencing stale lease epochs, and supporting graceful shutdown.
 */
class BrowserRuntimeBridge(
    private val workerId: String,
    private val maxConcurrentSessions: Int = 2,
    private val nowProvider: () -> Long = { System.currentTimeMillis() },
) {
    private val sessions = ConcurrentHashMap<String, AndroidBrowserSessionState>()
    @Volatile
    private var draining: Boolean = false

    fun capabilities(): AndroidBrowserCapabilities = AndroidBrowserCapabilities(
        maxConcurrentSessions = maxConcurrentSessions.coerceAtLeast(1),
    )

    fun heartbeat(): AndroidBrowserHeartbeat = AndroidBrowserHeartbeat(
        workerId = workerId,
        capabilities = capabilities(),
        online = !draining,
        activeSessions = sessions.size,
        observedAtEpochMs = nowProvider(),
    )

    fun isSafeNavigationUrl(rawUrl: String): Boolean {
        return try {
            val uri = URI(rawUrl.trim())
            val scheme = uri.scheme?.lowercase() ?: return false
            if (scheme != "https" && scheme != "http") return false
            if (!uri.userInfo.isNullOrEmpty()) return false
            val host = uri.host?.lowercase() ?: return false
            if (
                host == "localhost" ||
                host == "0.0.0.0" ||
                host == "::1" ||
                host.startsWith("127.") ||
                host.startsWith("10.") ||
                host.startsWith("192.168.") ||
                host.startsWith("169.254.") ||
                host.endsWith(".local") ||
                host.endsWith(".internal") ||
                host.endsWith(".localhost")
            ) {
                return false
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    fun createSession(sessionId: String, startUrl: String = "about:blank", leaseEpoch: Int = 1): AndroidBrowserSessionState {
        check(!draining) { "Android browser runtime is draining." }
        check(sessions.size < maxConcurrentSessions) { "Android browser capacity reached." }
        if (startUrl != "about:blank") {
            require(isSafeNavigationUrl(startUrl)) { "SSRF policy blocked startUrl." }
        }
        val state = AndroidBrowserSessionState(
            sessionId = sessionId,
            providerSessionId = "and_${sessionId.take(16)}",
            leaseEpoch = leaseEpoch,
            url = startUrl,
        )
        sessions[state.providerSessionId] = state
        return state
    }

    fun navigate(providerSessionId: String, commandId: String, leaseEpoch: Int, url: String): AndroidBrowserCommandResult {
        val current = sessions[providerSessionId]
            ?: return AndroidBrowserCommandResult(commandId, "", leaseEpoch, false, error = "Session not found")
        if (current.leaseEpoch != leaseEpoch) {
            return AndroidBrowserCommandResult(
                commandId = commandId,
                sessionId = current.sessionId,
                leaseEpoch = leaseEpoch,
                ok = false,
                error = "Stale lease epoch fenced ($leaseEpoch != ${current.leaseEpoch})",
            )
        }
        if (!isSafeNavigationUrl(url)) {
            return AndroidBrowserCommandResult(
                commandId = commandId,
                sessionId = current.sessionId,
                leaseEpoch = leaseEpoch,
                ok = false,
                error = "SSRF policy blocked navigation URL",
            )
        }
        val updated = current.copy(url = url, title = url)
        sessions[providerSessionId] = updated
        return AndroidBrowserCommandResult(commandId, updated.sessionId, leaseEpoch, true, url = updated.url)
    }

    fun closeSession(providerSessionId: String): Boolean = sessions.remove(providerSessionId) != null

    fun shutdown(): Int {
        draining = true
        val count = sessions.size
        sessions.clear()
        return count
    }
}
