package com.atax.localworker.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/**
 * Versioned command contract for ATAX -> Android Remote automation.
 *
 * Keep command arguments explicit and typed at the control-plane boundary.
 * The Android worker must reject unknown commands, expired commands, and
 * commands addressed to a different worker.
 */
@Serializable
data class AndroidAutomationCommandEvent(
    val schemaVersion: Int = 1,
    val commandId: String = "",
    val workerId: String = "",
    val command: String = "",
    val packageName: String? = null,
    val url: String? = null,
    val issuedAt: String? = null,
    val expiresAt: String? = null,
    val idempotencyKey: String? = null,
    val requestedBy: String? = null,
    val requireUserAction: Boolean = false,
)

/** An app that can be launched through the Android launcher intent contract. */
@Serializable
data class AndroidInstalledAppDto(
    val packageName: String,
    val label: String,
    val versionName: String? = null,
    val versionCode: Long? = null,
    val launchable: Boolean = true,
)

/** Bounded, deterministic app inventory response. */
@Serializable
data class AndroidAppInventoryResponse(
    val ok: Boolean = true,
    val workerId: String = "",
    val observedAt: String? = null,
    val totalCount: Int = 0,
    val offset: Int = 0,
    val limit: Int = 100,
    val apps: List<AndroidInstalledAppDto> = emptyList(),
)

/** Receipt returned by the Android worker after command execution. */
@Serializable
data class AndroidAutomationResultRequest(
    val schemaVersion: Int = 1,
    val commandId: String,
    val workerId: String,
    val status: String,
    val message: String? = null,
    val packageName: String? = null,
    val url: String? = null,
    val startedAt: String? = null,
    val completedAt: String? = null,
    val details: JsonObject? = null,
)

/** Backward-compatible content hint for remote messages. */
object RemoteMessageContentFormats {
    const val PLAIN_TEXT = "plain_text"
    const val MARKDOWN = "markdown"
    const val HTML = "html"
}
