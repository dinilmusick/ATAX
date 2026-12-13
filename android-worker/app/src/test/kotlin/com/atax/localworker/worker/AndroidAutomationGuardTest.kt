package com.atax.localworker.worker

import com.atax.localworker.model.AndroidAutomationActions
import com.atax.localworker.model.AndroidAutomationCommandEvent
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class AndroidAutomationGuardTest {

    private val localWorker = "SO-51C-android-arm64-v8a"

    @Test
    fun evaluate_rejectsWorkerMismatchUnsupportedActionAndExpiredCommands() {
        val guard = AndroidAutomationGuard()
        val now = Instant.parse("2026-12-13T10:00:00Z").toEpochMilli()

        val wrongWorker = guard.evaluate(
            AndroidAutomationCommandEvent(
                commandId = "acmd_1",
                workerId = "other-worker",
                action = AndroidAutomationActions.LIST_APPS,
            ),
            localWorker,
            now,
        )
        assertTrue(wrongWorker is AndroidAutomationGuard.ValidationDecision.Rejected)
        assertEquals("WORKER_MISMATCH", (wrongWorker as AndroidAutomationGuard.ValidationDecision.Rejected).errorCode)

        val badAction = guard.evaluate(
            AndroidAutomationCommandEvent(
                commandId = "acmd_2",
                workerId = localWorker,
                action = "exec_shell",
            ),
            localWorker,
            now,
        )
        assertTrue(badAction is AndroidAutomationGuard.ValidationDecision.Rejected)
        assertEquals("UNSUPPORTED_ACTION", (badAction as AndroidAutomationGuard.ValidationDecision.Rejected).errorCode)

        val expired = guard.evaluate(
            AndroidAutomationCommandEvent(
                commandId = "acmd_3",
                workerId = localWorker,
                action = AndroidAutomationActions.LIST_APPS,
                expiresAt = "2026-12-13T09:59:00Z",
            ),
            localWorker,
            now,
        )
        assertTrue(expired is AndroidAutomationGuard.ValidationDecision.Rejected)
        assertTrue((expired as AndroidAutomationGuard.ValidationDecision.Rejected).expired)
    }

    @Test
    fun evaluate_deduplicatesByCommandIdAndIdempotencyKey() {
        val guard = AndroidAutomationGuard()
        val now = Instant.parse("2026-12-13T10:00:00Z").toEpochMilli()

        val cmd1 = AndroidAutomationCommandEvent(
            commandId = "acmd_10",
            workerId = localWorker,
            action = AndroidAutomationActions.OPEN_URL,
            idempotencyKey = "idem-1",
            expiresAt = "2026-12-13T10:05:00Z",
        )
        val first = guard.evaluate(cmd1, localWorker, now)
        assertTrue(first is AndroidAutomationGuard.ValidationDecision.Accepted)

        val dupId = guard.evaluate(cmd1, localWorker, now)
        assertTrue(dupId is AndroidAutomationGuard.ValidationDecision.Duplicate)

        val dupIdem = guard.evaluate(cmd1.copy(commandId = "acmd_11"), localWorker, now)
        assertTrue(dupIdem is AndroidAutomationGuard.ValidationDecision.Duplicate)
    }

    @Test
    fun evaluate_requiresConfirmationForSensitiveActionsAndBlocksSecurityPackages() {
        val guard = AndroidAutomationGuard()
        val now = Instant.parse("2026-12-13T10:00:00Z").toEpochMilli()

        val destructiveClick = guard.evaluate(
            AndroidAutomationCommandEvent(
                commandId = "acmd_20",
                workerId = localWorker,
                action = AndroidAutomationActions.UI_CLICK,
                args = buildJsonObject { put("text", "Delete Account") },
            ),
            localWorker,
            now,
        )
        assertTrue(destructiveClick is AndroidAutomationGuard.ValidationDecision.Accepted)
        assertTrue((destructiveClick as AndroidAutomationGuard.ValidationDecision.Accepted).needsUserConfirmation)

        val safeInspect = guard.evaluate(
            AndroidAutomationCommandEvent(
                commandId = "acmd_21",
                workerId = localWorker,
                action = AndroidAutomationActions.UI_INSPECT,
            ),
            localWorker,
            now,
        )
        assertTrue(safeInspect is AndroidAutomationGuard.ValidationDecision.Accepted)
        assertFalse((safeInspect as AndroidAutomationGuard.ValidationDecision.Accepted).needsUserConfirmation)

        assertTrue(AndroidAutomationGuard.isBlockedSecurityPackage("com.android.permissioncontroller"))
        assertTrue(AndroidAutomationGuard.isBlockedSecurityPackage("com.android.packageinstaller"))
        assertTrue(AndroidAutomationGuard.isBlockedSecurityPackage("com.android.settings"))
        assertFalse(AndroidAutomationGuard.isBlockedSecurityPackage("com.android.chrome"))
    }
}
