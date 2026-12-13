package com.atax.localworker.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import java.io.File
import java.net.URI

val DEFAULT_ATAX_FLEET_URLS: List<String> = listOf(
    "https://atax.dextro1n1laevo.workers.dev",
    "https://atax.todadjp.workers.dev",
)

val ATAX_JSON: Json = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
}

enum class WorkerRuntimeStatus(val label: String) {
    STOPPED("Offline"),
    STARTING("Starting…"),
    CONNECTED_IDLE("Online · Idle (Realtime SSE)"),
    RUNNING_JOB("Online · Running Job"),
    DRAINING("Draining Active Task…"),
    RECONNECTING("Reconnecting…"),
    ERROR("Error"),
}

data class WorkerSnapshot(
    val status: WorkerRuntimeStatus = WorkerRuntimeStatus.STOPPED,
    val workerId: String = "",
    val activeServerUrl: String? = null,
    val fleetUrls: List<String> = DEFAULT_ATAX_FLEET_URLS,
    val eventMode: String = "disconnected",
    val currentJobId: String? = null,
    val currentRepoName: String? = null,
    val currentStepName: String? = null,
    val draining: Boolean = false,
    val errorMessage: String? = null,
    val logs: List<String> = emptyList(),
)

@Serializable
data class WorkerRegistrationRequest(
    val workerId: String,
    val hostname: String,
    val platform: String = "android",
    val arch: String,
    val osRelease: String,
    val cpus: Int,
    val workspaceRoot: String,
    val capabilities: List<String>,
    val metadata: JsonObject,
)

@Serializable
data class WorkerDto(
    val worker_id: String,
    val status: String = "idle",
    val current_job_id: String? = null,
    val online: Boolean = true,
)

@Serializable
data class RegisterResponse(
    val ok: Boolean = true,
    val worker: WorkerDto? = null,
    val fleetUrls: List<String> = emptyList(),
)

@Serializable
data class FleetResponse(
    val ok: Boolean = true,
    val fleetUrls: List<String> = emptyList(),
)

@Serializable
data class HeartbeatRequest(
    val workerId: String,
    val status: String? = null,
    val currentJobId: String? = null,
)

@Serializable
data class PollRequest(
    val workerId: String,
)

@Serializable
data class WorkerJobStepDto(
    val name: String,
    val cmd: String,
)

@Serializable
data class WorkerJobDto(
    val job_id: String,
    val repo_url: String,
    val repo_name: String,
    val ref: String = "main",
    val steps: List<WorkerJobStepDto> = emptyList(),
    val env: Map<String, String> = emptyMap(),
    val timeout_ms: Long = 900_000L,
)

@Serializable
data class PollResponse(
    val ok: Boolean = true,
    val job: WorkerJobDto? = null,
    val cancelJobId: String? = null,
)

@Serializable
data class StepReportRequest(
    val workerId: String,
    val step: String,
    val status: String,
    val exitCode: Int? = null,
)

@Serializable
data class LogReportRequest(
    val workerId: String,
    val step: String,
    val stream: String,
    val text: String,
)

@Serializable
data class CompleteJobRequest(
    val workerId: String,
    val status: String,
    val exitCode: Int? = null,
    val error: String? = null,
)

@Serializable
data class CancelAwareResponse(
    val ok: Boolean = true,
    val cancelRequested: Boolean = false,
)

@Serializable
data class SseConnectedEvent(
    val mode: String = "supabase_realtime",
    val workerId: String? = null,
    val fleetUrls: List<String> = emptyList(),
    val hasQueuedJob: Boolean = false,
    val ts: String? = null,
)

@Serializable
data class SseFleetEvent(
    val table: String = "atax_workers",
    val eventType: String = "UPDATE",
    val appUrl: String = "",
    val status: String? = null,
    val ts: String? = null,
)

@Serializable
data class SseJobEvent(
    val table: String = "atax_local_worker_jobs",
    val eventType: String = "UPDATE",
    val jobId: String? = null,
    val status: String? = null,
    val cancelRequested: Boolean = false,
    val preferredWorkerId: String? = null,
    val workerId: String? = null,
    val ts: String? = null,
)

@Serializable
data class EnrollStartRequest(
    val workerId: String,
    val hostname: String,
    val platform: String = "android",
    val arch: String,
)

@Serializable
data class EnrollStartResponse(
    val ok: Boolean = true,
    val sessionId: String = "",
    val userCode: String = "",
    val pairSecret: String = "",
    val verificationUrl: String = "",
    val expiresAt: String? = null,
    val fleetUrls: List<String> = emptyList(),
)

@Serializable
data class EnrollApprovedEvent(
    val ok: Boolean = true,
    val sessionId: String = "",
    val userCode: String? = null,
    val workerId: String = "",
    val tokenId: String? = null,
    val token: String = "",
    val approvedBy: String? = null,
    val fleetUrls: List<String> = emptyList(),
)


@Serializable
data class RemoteMessageDto(
    val id: String = "",
    val workerId: String = "",
    val senderType: String = "mcp_agent",
    val senderLabel: String = "",
    val body: String = "",
    val contentFormat: String = RemoteMessageContentFormats.PLAIN_TEXT,
    val metadata: JsonObject? = null,
    val createdAt: String? = null,
    val expiresAt: String? = null,
)

@Serializable
data class MessagesResponse(
    val ok: Boolean = true,
    val workerId: String = "",
    val retentionDays: Int = 30,
    val count: Int = 0,
    val messages: List<RemoteMessageDto> = emptyList(),
)

@Serializable
data class SendMessageRequest(
    val workerId: String,
    val body: String,
    val contentFormat: String = RemoteMessageContentFormats.PLAIN_TEXT,
    val senderLabel: String? = null,
)

@Serializable
data class SendMessageResponse(
    val ok: Boolean = true,
    val retentionDays: Int = 30,
    val message: RemoteMessageDto? = null,
)

@Serializable
data class AndroidAppInstallEvent(
    val installId: String = "",
    val workerId: String = "",
    val appName: String = "",
    val apkUrl: String = "",
    val packageName: String? = null,
    val versionName: String? = null,
    val sha256: String? = null,
    val notes: String? = null,
    val requestedBy: String? = null,
    val createdAt: String? = null,
)

data class PendingAppInstallState(
    val installId: String,
    val appName: String,
    val versionName: String? = null,
    val packageName: String? = null,
    val notes: String? = null,
    val status: String = "downloading", // downloading | ready | error
    val apkFilePath: String? = null,
    val error: String? = null,
)

data class PairingState(
    val pairingActive: Boolean = false,
    val userCode: String? = null,
    val verificationUrl: String? = null,
    val statusMessage: String? = null,
    val error: String? = null,
)

fun buildPairBrowserUrl(verificationUrl: String): String {
    val clean = verificationUrl.trim()
    val sep = if (clean.contains("?")) "&" else "?"
    return "${clean}${sep}app_redirect=ataxworker%3A%2F%2Fpaired"
}

fun sanitizeWorkerId(raw: String): String {
    val cleaned = raw.trim()
        .replace(Regex("[^a-zA-Z0-9._-]+"), "-")
        .replace(Regex("-{2,}"), "-")
        .trim('-', '.')
    val candidate = when {
        cleaned.length < 2 -> "android-worker"
        cleaned.length > 80 -> cleaned.take(80).trimEnd('-', '.')
        else -> cleaned
    }
    return if (candidate.length >= 2) candidate else "android-worker"
}

fun parseFleetUrls(raw: String): List<String> {
    val seen = LinkedHashSet<String>()
    val tokens = raw.split(',', '\n', '\r', ' ', '\t')
    for (token in tokens) {
        val trimmed = token.trim().trimEnd('/')
        if (trimmed.isEmpty()) continue
        val isHttps = trimmed.startsWith("https://")
        val isLocalHttp = trimmed.startsWith("http://localhost") ||
            trimmed.startsWith("http://127.0.0.1") ||
            trimmed.startsWith("http://10.0.2.2")
        if ((isHttps || isLocalHttp) && trimmed.length <= 512) {
            seen.add(trimmed)
        }
    }
    return seen.toList()
}

private val SAFE_REPO_NAME_REGEX = Regex("^[a-zA-Z0-9._-]{1,100}$")

fun resolveSafeRepoDir(workspaceRoot: File, repoName: String): File {
    require(SAFE_REPO_NAME_REGEX.matches(repoName)) {
        "Invalid repoName \"$repoName\": only letters, digits, ., _, - are allowed"
    }
    val canonicalRoot = workspaceRoot.canonicalFile
    val target = File(canonicalRoot, repoName).canonicalFile
    val rootPrefix = canonicalRoot.path.trimEnd(File.separatorChar) + File.separatorChar
    require(target.path.startsWith(rootPrefix)) {
        "Path traversal rejected outside workspace root"
    }
    return target
}

fun buildGitHubArchiveUrl(repoUrl: String, ref: String = "main"): String? {
    val safeRef = ref.trim().ifEmpty { "main" }
    if (safeRef.contains("..") || safeRef.any { it.isISOControl() || it.isWhitespace() }) {
        return null
    }
    val uri = runCatching { URI(repoUrl.trim()) }.getOrNull() ?: return null
    val host = uri.host?.lowercase() ?: return null
    if (host != "github.com" && host != "www.github.com") return null
    val segments = uri.path.orEmpty()
        .trim('/')
        .split('/')
        .filter { it.isNotEmpty() }
    if (segments.size < 2) return null
    val owner = segments[0]
    val repo = segments[1].removeSuffix(".git")
    if (owner.isEmpty() || repo.isEmpty()) return null
    return "https://github.com/$owner/$repo/archive/$safeRef.zip"
}
