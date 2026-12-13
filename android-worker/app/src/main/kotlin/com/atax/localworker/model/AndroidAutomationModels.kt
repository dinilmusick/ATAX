package com.atax.localworker.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

object AndroidAutomationActions {
    const val LIST_APPS = "list_apps"
    const val LAUNCH_APP = "launch_app"
    const val OPEN_URL = "open_url"
    const val ACCESSIBILITY_STATUS = "accessibility_status"
    const val UI_INSPECT = "ui_inspect"
    const val UI_CLICK = "ui_click"
    const val UI_SCROLL = "ui_scroll"
    const val UI_SWIPE = "ui_swipe"
    const val UI_INPUT_TEXT = "ui_input_text"
    const val UI_FOCUS = "ui_focus"
    const val UI_NAVIGATE = "ui_navigate"
    const val UI_WAIT_FOR = "ui_wait_for"

    val ACCESSIBILITY_ACTIONS: Set<String> = setOf(
        UI_INSPECT,
        UI_CLICK,
        UI_SCROLL,
        UI_SWIPE,
        UI_INPUT_TEXT,
        UI_FOCUS,
        UI_NAVIGATE,
        UI_WAIT_FOR,
    )

    val ALL_ALLOWED: Set<String> = setOf(
        LIST_APPS,
        LAUNCH_APP,
        OPEN_URL,
        ACCESSIBILITY_STATUS,
    ) + ACCESSIBILITY_ACTIONS
}

object AndroidCommandStatuses {
    const val QUEUED = "queued"
    const val DISPATCHED = "dispatched"
    const val ACCEPTED = "accepted"
    const val RUNNING = "running"
    const val SUCCEEDED = "succeeded"
    const val FAILED = "failed"
    const val EXPIRED = "expired"
    const val CANCELLED = "cancelled"
    const val REQUIRES_USER_ACTION = "requires_user_action"

    val TERMINAL: Set<String> = setOf(
        SUCCEEDED,
        FAILED,
        EXPIRED,
        CANCELLED,
        REQUIRES_USER_ACTION,
    )
}

/**
 * Versioned command contract for ATAX -> Android Remote automation.
 * Supports both the canonical `action` + `args` wire shape and legacy top-level fields.
 */
@Serializable
data class AndroidAutomationCommandEvent(
    val schemaVersion: Int = 1,
    val commandId: String = "",
    val workerId: String = "",
    val action: String = "",
    val command: String = "",
    val args: JsonObject = buildJsonObject {},
    val status: String = AndroidCommandStatuses.QUEUED,
    val packageName: String? = null,
    val url: String? = null,
    val createdAt: String? = null,
    val issuedAt: String? = null,
    val expiresAt: String? = null,
    val idempotencyKey: String? = null,
    val requestedBy: String? = null,
    val timeoutMs: Long = 15_000L,
    val requiresConfirmation: Boolean = false,
    val requireUserAction: Boolean = false,
) {
    fun resolvedAction(): String = action.trim().ifEmpty { command.trim() }

    fun argString(key: String): String? =
        args[key]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
}

@Serializable
data class AndroidCommandsResponse(
    val ok: Boolean = true,
    val workerId: String = "",
    val count: Int = 0,
    val commands: List<AndroidAutomationCommandEvent> = emptyList(),
)

/** An app that can be launched through the Android launcher intent contract. */
@Serializable
data class AndroidInstalledAppDto(
    val packageName: String,
    val label: String,
    val versionName: String? = null,
    val versionCode: Long? = null,
    val launchable: Boolean = true,
    val isSystemApp: Boolean = false,
)

/** Bounded, deterministic app inventory response. */
@Serializable
data class AndroidAppInventoryResponse(
    val ok: Boolean = true,
    val workerId: String = "",
    val observedAt: String? = null,
    val query: String = "",
    val totalCount: Int = 0,
    val offset: Int = 0,
    val limit: Int = 100,
    val hasMore: Boolean = false,
    val apps: List<AndroidInstalledAppDto> = emptyList(),
)

/** Receipt returned by the Android worker after command execution. */
@Serializable
data class AndroidAutomationResultRequest(
    val schemaVersion: Int = 1,
    val commandId: String,
    val workerId: String,
    val status: String,
    val result: JsonElement? = null,
    val errorCode: String? = null,
    val errorMessage: String? = null,
)

@Serializable
data class AndroidAutomationResultResponse(
    val ok: Boolean = true,
)

@Serializable
data class AndroidCapabilitiesReportRequest(
    val workerId: String,
    val accessibilityEnabled: Boolean,
    val accessibilityServiceRunning: Boolean,
    val foregroundActive: Boolean = false,
    val activeCommandId: String? = null,
    val activeAction: String? = null,
    val installedAppCount: Int = 0,
    val supportedActions: List<String> = AndroidAutomationActions.ALL_ALLOWED.toList(),
    val messageFormats: List<String> = listOf(
        RemoteMessageContentFormats.PLAIN_TEXT,
        RemoteMessageContentFormats.MARKDOWN,
        RemoteMessageContentFormats.HTML,
    ),
    val androidSdk: Int = 0,
    val deviceModel: String = "",
    val revokedAt: String? = null,
)

@Serializable
data class AndroidCapabilitiesResponse(
    val ok: Boolean = true,
)

@Serializable
data class UiBoundsDto(
    val left: Int,
    val top: Int,
    val right: Int,
    val bottom: Int,
)

@Serializable
data class UiNodeSnapshotDto(
    val nodeId: String,
    val depth: Int,
    val className: String? = null,
    val viewId: String? = null,
    val text: String? = null,
    val contentDescription: String? = null,
    val clickable: Boolean = false,
    val editable: Boolean = false,
    val scrollable: Boolean = false,
    val focusable: Boolean = false,
    val focused: Boolean = false,
    val checked: Boolean = false,
    val enabled: Boolean = true,
    val visible: Boolean = true,
    val isPassword: Boolean = false,
    val actions: List<String> = emptyList(),
    val bounds: UiBoundsDto? = null,
)

@Serializable
data class UiWindowSnapshotDto(
    val observedAt: String,
    val packageName: String? = null,
    val windowTitle: String? = null,
    val nodeCount: Int = 0,
    val truncated: Boolean = false,
    val redactedPasswordNodes: Int = 0,
    val nodes: List<UiNodeSnapshotDto> = emptyList(),
)

/** Backward-compatible content hint for remote messages. */
object RemoteMessageContentFormats {
    const val PLAIN_TEXT = "plain_text"
    const val MARKDOWN = "markdown"
    const val HTML = "html"

    fun normalize(raw: String?): String = when (raw?.trim()?.lowercase()) {
        MARKDOWN -> MARKDOWN
        HTML -> HTML
        else -> PLAIN_TEXT
    }
}

data class AndroidAutomationActivityRecord(
    val commandId: String,
    val action: String,
    val status: String,
    val summary: String,
    val requestedBy: String = "atax",
    val errorCode: String? = null,
    val errorMessage: String? = null,
    val timestamp: String = "",
)

data class PendingConfirmationRequest(
    val commandId: String,
    val action: String,
    val requestedBy: String,
    val reason: String,
    val summary: String,
    val expiresAt: String? = null,
)

data class AndroidAutomationUiState(
    val accessibilityEnabled: Boolean = false,
    val accessibilityServiceRunning: Boolean = false,
    val accessibilityRevokedAt: String? = null,
    val automationStoppedByUser: Boolean = false,
    val activeCommandId: String? = null,
    val activeAction: String? = null,
    val activeSummary: String? = null,
    val installedApps: List<AndroidInstalledAppDto> = emptyList(),
    val installedAppCount: Int = 0,
    val recentCommands: List<AndroidAutomationActivityRecord> = emptyList(),
    val pendingConfirmation: PendingConfirmationRequest? = null,
    val lastError: String? = null,
)
