package com.atax.localworker.worker

import com.atax.localworker.model.AndroidAutomationActions
import com.atax.localworker.model.AndroidAutomationCommandEvent
import java.time.Instant

/**
 * Pure-JVM safety & policy guard for incoming Android automation commands.
 *
 * Enforces:
 * - Target workerId matching
 * - Typed action allowlist
 * - Expiration check (rejects stale commands)
 * - Bounded idempotency / duplicate-command deduplication
 * - System security-settings package blocking (never bypass Android permission/security prompts)
 * - Explicit user-confirmation detection for sensitive or potentially destructive UI actions
 */
class AndroidAutomationGuard(
    private val maxTrackedIds: Int = 256,
) {
    private val lock = Any()
    private val seenCommandIds = LinkedHashSet<String>()
    private val seenIdempotencyKeys = LinkedHashSet<String>()

    sealed class ValidationDecision {
        data class Accepted(
            val action: String,
            val needsUserConfirmation: Boolean,
            val confirmationReason: String? = null,
        ) : ValidationDecision()

        data class Duplicate(val reason: String) : ValidationDecision()

        data class Rejected(
            val errorCode: String,
            val errorMessage: String,
            val expired: Boolean = false,
        ) : ValidationDecision()
    }

    fun evaluate(
        command: AndroidAutomationCommandEvent,
        localWorkerId: String,
        nowMillis: Long = System.currentTimeMillis(),
    ): ValidationDecision {
        val cmdId = command.commandId.trim()
        if (cmdId.isEmpty()) {
            return ValidationDecision.Rejected("INVALID_COMMAND", "Command is missing commandId")
        }
        if (command.workerId.trim() != localWorkerId.trim()) {
            return ValidationDecision.Rejected(
                "WORKER_MISMATCH",
                "Command targets worker '${command.workerId}', not '$localWorkerId'",
            )
        }
        val action = command.resolvedAction()
        if (action !in AndroidAutomationActions.ALL_ALLOWED) {
            return ValidationDecision.Rejected(
                "UNSUPPORTED_ACTION",
                "Action '$action' is not in the Android automation allowlist",
            )
        }

        // Reject expired commands before executing anything
        val expiresAtRaw = command.expiresAt?.trim().orEmpty()
        if (expiresAtRaw.isNotEmpty()) {
            val expiresAtMillis = runCatching { Instant.parse(expiresAtRaw).toEpochMilli() }.getOrNull()
            if (expiresAtMillis != null && expiresAtMillis <= nowMillis) {
                return ValidationDecision.Rejected(
                    errorCode = "COMMAND_EXPIRED",
                    errorMessage = "Command expired at $expiresAtRaw",
                    expired = true,
                )
            }
        }

        // Deduplicate repeated command delivery or idempotency key replays
        val idemKey = command.idempotencyKey?.trim()?.takeIf { it.isNotEmpty() }
        synchronized(lock) {
            if (seenCommandIds.contains(cmdId)) {
                return ValidationDecision.Duplicate("Command $cmdId was already processed")
            }
            if (idemKey != null && seenIdempotencyKeys.contains(idemKey)) {
                return ValidationDecision.Duplicate("Idempotency key '$idemKey' was already processed")
            }
            remember(seenCommandIds, cmdId)
            if (idemKey != null) {
                remember(seenIdempotencyKeys, idemKey)
            }
        }

        val confirmationReason = detectSensitiveConfirmationReason(command, action)
        return ValidationDecision.Accepted(
            action = action,
            needsUserConfirmation = confirmationReason != null,
            confirmationReason = confirmationReason,
        )
    }

    fun clearHistory() {
        synchronized(lock) {
            seenCommandIds.clear()
            seenIdempotencyKeys.clear()
        }
    }

    private fun remember(set: LinkedHashSet<String>, value: String) {
        set.add(value)
        while (set.size > maxTrackedIds) {
            val first = set.iterator().next()
            set.remove(first)
        }
    }

    companion object {
        /**
         * Packages whose UI must never be automated via AccessibilityService so ATAX
         * cannot silently grant permissions, disable security controls, or uninstall apps.
         */
        val BLOCKED_SECURITY_PACKAGES: Set<String> = setOf(
            "com.android.packageinstaller",
            "com.google.android.packageinstaller",
            "com.android.permissioncontroller",
            "com.google.android.permissioncontroller",
            "com.android.settings",
            "com.android.vpndialogs",
            "com.android.systemui.media.projection",
        )

        private val SENSITIVE_KEYWORDS = listOf(
            "delete",
            "erase",
            "factory reset",
            "reset",
            "uninstall",
            "remove account",
            "sign out",
            "pay",
            "purchase",
            "buy now",
            "transfer",
            "send money",
            "confirm order",
            "grant",
            "allow",
            "format",
        )

        fun isBlockedSecurityPackage(packageName: String?): Boolean {
            val pkg = packageName?.trim()?.lowercase().orEmpty()
            if (pkg.isEmpty()) return false
            return pkg in BLOCKED_SECURITY_PACKAGES
        }

        fun detectSensitiveConfirmationReason(
            command: AndroidAutomationCommandEvent,
            action: String,
        ): String? {
            if (command.requiresConfirmation || command.requireUserAction) {
                return "Caller marked this $action command as requiring explicit user confirmation."
            }
            if (action == AndroidAutomationActions.UI_CLICK || action == AndroidAutomationActions.UI_INPUT_TEXT) {
                val combined = listOfNotNull(
                    command.argString("text"),
                    command.argString("contentDescription"),
                    command.argString("viewId"),
                ).joinToString(" ").lowercase()
                val hit = SENSITIVE_KEYWORDS.firstOrNull { keyword -> combined.contains(keyword) }
                if (hit != null) {
                    return "Target UI element matches sensitive keyword '$hit'; explicit user confirmation is required."
                }
            }
            return null
        }
    }
}
