package com.atax.localworker.accessibility

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import com.atax.localworker.model.AndroidAutomationActions
import com.atax.localworker.model.UiBoundsDto
import com.atax.localworker.model.UiNodeSnapshotDto
import com.atax.localworker.model.UiWindowSnapshotDto
import com.atax.localworker.worker.AndroidAutomationGuard
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive
import java.time.Instant
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * User-authorized Android AccessibilityService for ATAX Remote phone automation.
 *
 * Security & Consent boundaries:
 * - Disabled by default; never silently enabled or bypassed.
 * - Redacts password input values from UI inspection snapshots and refuses to type into password fields.
 * - Blocks automation against system permission/package-installer/settings dialogs.
 * - Uses semantic AccessibilityNodeInfo actions first, falling back to bounded gesture dispatch
 *   only when explicitly requested or required (e.g., ui_swipe).
 * - Immediately stops running operations on revocation or user Stop Automation request.
 */
class AtaxAccessibilityService : AccessibilityService() {

    override fun onServiceConnected() {
        super.onServiceConnected()
        instanceRef.set(this)
        serviceRunning.set(true)
        revokedAtRef.set(null)
        onStateChangedListener?.invoke(true, null)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Event-driven: we inspect on demand when an authorized command is dispatched.
    }

    override fun onInterrupt() {
        stopRequested.set(true)
    }

    override fun onUnbind(intent: Intent?): Boolean {
        val now = Instant.now().toString()
        serviceRunning.set(false)
        instanceRef.compareAndSet(this, null)
        revokedAtRef.set(now)
        onStateChangedListener?.invoke(false, now)
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        val now = Instant.now().toString()
        serviceRunning.set(false)
        instanceRef.compareAndSet(this, null)
        if (revokedAtRef.get() == null) {
            revokedAtRef.set(now)
        }
        onStateChangedListener?.invoke(false, revokedAtRef.get())
        super.onDestroy()
    }

    data class ActionOutcome(
        val succeeded: Boolean,
        val summary: String,
        val errorCode: String? = null,
        val errorMessage: String? = null,
        val snapshot: UiWindowSnapshotDto? = null,
        val usedGestureFallback: Boolean = false,
    )

    fun executeAction(action: String, args: JsonObject): ActionOutcome {
        stopRequested.set(false)
        val root = rootInActiveWindow
        val activePackage = root?.packageName?.toString()

        if (action != AndroidAutomationActions.UI_NAVIGATE && AndroidAutomationGuard.isBlockedSecurityPackage(activePackage)) {
            return ActionOutcome(
                succeeded = false,
                summary = "Blocked automated interaction with system security screen ($activePackage)",
                errorCode = "SECURITY_PACKAGE_BLOCKED",
                errorMessage = "ATAX blocks automated UI interaction with system security, permission, and settings screens ($activePackage).",
            )
        }

        return when (action) {
            AndroidAutomationActions.UI_INSPECT -> handleInspect(root, args)
            AndroidAutomationActions.UI_CLICK -> handleClick(root, args)
            AndroidAutomationActions.UI_FOCUS -> handleFocus(root, args)
            AndroidAutomationActions.UI_SCROLL -> handleScroll(root, args)
            AndroidAutomationActions.UI_SWIPE -> handleSwipe(args)
            AndroidAutomationActions.UI_INPUT_TEXT -> handleInputText(root, args)
            AndroidAutomationActions.UI_NAVIGATE -> handleNavigate(args)
            AndroidAutomationActions.UI_WAIT_FOR -> handleWaitFor(args)
            else -> ActionOutcome(
                succeeded = false,
                summary = "Unsupported accessibility action '$action'",
                errorCode = "UNSUPPORTED_ACTION",
                errorMessage = "Action '$action' is not supported by AtaxAccessibilityService",
            )
        }
    }

    private fun handleInspect(root: AccessibilityNodeInfo?, args: JsonObject): ActionOutcome {
        if (root == null) {
            return ActionOutcome(
                succeeded = false,
                summary = "No active window available to inspect",
                errorCode = "NO_ACTIVE_WINDOW",
                errorMessage = "No accessible active window is currently available (screen may be locked or off).",
            )
        }
        val maxDepth = (args["maxDepth"]?.jsonPrimitive?.intOrNull ?: 8).coerceIn(1, 15)
        val maxNodes = (args["maxNodes"]?.jsonPrimitive?.intOrNull ?: 100).coerceIn(1, 250)
        val includeInvisible = args["includeInvisible"]?.jsonPrimitive?.booleanOrNull ?: false
        val snap = captureSnapshot(root, maxDepth, maxNodes, includeInvisible)
        return ActionOutcome(
            succeeded = true,
            summary = "Inspected ${snap.nodeCount} UI nodes in ${snap.packageName ?: "active window"}",
            snapshot = snap,
        )
    }

    private fun handleClick(root: AccessibilityNodeInfo?, args: JsonObject): ActionOutcome {
        if (root == null) {
            return ActionOutcome(false, "No active window", "NO_ACTIVE_WINDOW", "No accessible active window found.")
        }
        val target = findMatchingNode(root, args)
            ?: return ActionOutcome(false, "Target element not found", "NODE_NOT_FOUND", "No accessible element matched the selector.")

        // Walk up to nearest clickable ancestor if target itself isn't clickable
        var clickable: AccessibilityNodeInfo? = target
        while (clickable != null && !clickable.isClickable) {
            clickable = clickable.parent
        }

        if (clickable != null && clickable.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
            val postSnap = captureSnapshot(rootInActiveWindow ?: root, maxDepth = 6, maxNodes = 60, includeInvisible = false)
            return ActionOutcome(true, "Clicked element semantically", snapshot = postSnap)
        }

        val allowGestureFallback = args["allowGestureFallback"]?.jsonPrimitive?.booleanOrNull ?: false
        if (allowGestureFallback) {
            val rect = Rect()
            target.getBoundsInScreen(rect)
            if (!rect.isEmpty) {
                val tapped = dispatchTapGesture(rect.exactCenterX(), rect.exactCenterY())
                if (tapped) {
                    val postSnap = captureSnapshot(rootInActiveWindow ?: root, maxDepth = 6, maxNodes = 60, includeInvisible = false)
                    return ActionOutcome(true, "Tapped element via gesture fallback", snapshot = postSnap, usedGestureFallback = true)
                }
            }
        }

        return ActionOutcome(
            succeeded = false,
            summary = "Element is not semantically clickable",
            errorCode = "CLICK_FAILED",
            errorMessage = "Target element did not accept ACTION_CLICK (pass allowGestureFallback=true if needed).",
        )
    }

    private fun handleFocus(root: AccessibilityNodeInfo?, args: JsonObject): ActionOutcome {
        if (root == null) {
            return ActionOutcome(false, "No active window", "NO_ACTIVE_WINDOW", "No accessible active window found.")
        }
        val target = findMatchingNode(root, args)
            ?: return ActionOutcome(false, "Target element not found", "NODE_NOT_FOUND", "No accessible element matched the selector.")

        val ok = target.performAction(AccessibilityNodeInfo.ACTION_FOCUS) ||
            target.performAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS)
        if (!ok) {
            return ActionOutcome(false, "Failed to focus element", "FOCUS_FAILED", "Target element rejected focus action.")
        }
        val postSnap = captureSnapshot(rootInActiveWindow ?: root, maxDepth = 6, maxNodes = 60, includeInvisible = false)
        return ActionOutcome(true, "Focused target element", snapshot = postSnap)
    }

    private fun handleScroll(root: AccessibilityNodeInfo?, args: JsonObject): ActionOutcome {
        if (root == null) {
            return ActionOutcome(false, "No active window", "NO_ACTIVE_WINDOW", "No accessible active window found.")
        }
        val direction = args["direction"]?.jsonPrimitive?.contentOrNull?.lowercase() ?: "down"
        val maxSteps = (args["maxSteps"]?.jsonPrimitive?.intOrNull ?: 1).coerceIn(1, 5)
        val hasSelector = listOf("nodeId", "viewId", "text", "contentDescription")
            .any { !args[it]?.jsonPrimitive?.contentOrNull.isNullOrBlank() }

        val target = if (hasSelector) {
            findMatchingNode(root, args)
        } else {
            findFirstScrollable(root)
        } ?: return ActionOutcome(
            succeeded = false,
            summary = "No scrollable container found",
            errorCode = "SCROLL_CONTAINER_NOT_FOUND",
            errorMessage = "No scrollable container matched in the active window.",
        )

        val actionId = when (direction) {
            "up", "left", "backward" -> AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
            else -> AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
        }

        var performed = 0
        for (step in 1..maxSteps) {
            if (stopRequested.get()) {
                return ActionOutcome(false, "Scroll stopped by user", "STOPPED_BY_USER", "Automation was stopped by user.")
            }
            if (!target.performAction(actionId)) break
            performed += 1
            if (step < maxSteps) Thread.sleep(200)
        }

        if (performed == 0) {
            return ActionOutcome(false, "Scroll action did not advance", "SCROLL_FAILED", "Container could not scroll $direction.")
        }
        val postSnap = captureSnapshot(rootInActiveWindow ?: root, maxDepth = 6, maxNodes = 60, includeInvisible = false)
        return ActionOutcome(true, "Scrolled $direction ($performed step(s))", snapshot = postSnap)
    }

    private fun handleSwipe(args: JsonObject): ActionOutcome {
        val dm = resources.displayMetrics
        val width = dm.widthPixels.toFloat().coerceAtLeast(1f)
        val height = dm.heightPixels.toFloat().coerceAtLeast(1f)
        val durationMs = (args["durationMs"]?.jsonPrimitive?.intOrNull ?: 300).coerceIn(100, 1500).toLong()
        val direction = args["direction"]?.jsonPrimitive?.contentOrNull?.lowercase()

        val (sx, sy, ex, ey) = when (direction) {
            "up" -> listOf(0.5f, 0.78f, 0.5f, 0.22f)
            "down" -> listOf(0.5f, 0.22f, 0.5f, 0.78f)
            "left" -> listOf(0.82f, 0.5f, 0.18f, 0.5f)
            "right" -> listOf(0.18f, 0.5f, 0.82f, 0.5f)
            else -> {
                val startX = args["startX"]?.jsonPrimitive?.doubleOrNull?.toFloat()?.coerceIn(0.05f, 0.95f)
                val startY = args["startY"]?.jsonPrimitive?.doubleOrNull?.toFloat()?.coerceIn(0.05f, 0.95f)
                val endX = args["endX"]?.jsonPrimitive?.doubleOrNull?.toFloat()?.coerceIn(0.05f, 0.95f)
                val endY = args["endY"]?.jsonPrimitive?.doubleOrNull?.toFloat()?.coerceIn(0.05f, 0.95f)
                if (startX == null || startY == null || endX == null || endY == null) {
                    return ActionOutcome(false, "Invalid swipe parameters", "INVALID_ARGS", "Provide direction or normalized coordinates.")
                }
                listOf(startX, startY, endX, endY)
            }
        }

        val path = Path().apply {
            moveTo(sx * width, sy * height)
            lineTo(ex * width, ey * height)
        }
        val ok = dispatchStrokeGesture(path, durationMs)
        if (!ok) {
            return ActionOutcome(false, "Swipe gesture failed", "SWIPE_FAILED", "Android rejected or cancelled the swipe gesture.")
        }
        val postSnap = rootInActiveWindow?.let { captureSnapshot(it, maxDepth = 6, maxNodes = 60, includeInvisible = false) }
        return ActionOutcome(true, "Performed swipe ${direction ?: "gesture"} (${durationMs}ms)", snapshot = postSnap, usedGestureFallback = true)
    }

    private fun handleInputText(root: AccessibilityNodeInfo?, args: JsonObject): ActionOutcome {
        if (root == null) {
            return ActionOutcome(false, "No active window", "NO_ACTIVE_WINDOW", "No accessible active window found.")
        }
        val inputText = args["inputText"]?.jsonPrimitive?.contentOrNull
            ?: return ActionOutcome(false, "Missing inputText", "INVALID_ARGS", "inputText is required")
        if (inputText.length > 1000) {
            return ActionOutcome(false, "Text too long", "TEXT_TOO_LONG", "inputText cannot exceed 1000 characters")
        }
        val target = findMatchingNode(root, args)
            ?: return ActionOutcome(false, "Editable field not found", "NODE_NOT_FOUND", "No editable element matched the selector.")

        if (target.isPassword) {
            return ActionOutcome(
                succeeded = false,
                summary = "Blocked automated entry into password field",
                errorCode = "PASSWORD_FIELD_BLOCKED",
                errorMessage = "For security, ATAX refuses automated text entry into password fields.",
            )
        }
        if (!target.isEditable) {
            return ActionOutcome(false, "Target element is not editable", "NODE_NOT_EDITABLE", "Matched element is not an editable text field.")
        }

        target.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        val clearExisting = args["clearExisting"]?.jsonPrimitive?.booleanOrNull ?: false
        val existingText = if (clearExisting) "" else target.text?.toString().orEmpty()
        val finalText = if (clearExisting || existingText.isEmpty()) inputText else "$existingText$inputText"
        val bundle = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, finalText.take(1000))
        }
        val ok = target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, bundle)
        if (!ok) {
            return ActionOutcome(false, "Failed to enter text", "INPUT_TEXT_FAILED", "Element rejected ACTION_SET_TEXT.")
        }
        val postSnap = captureSnapshot(rootInActiveWindow ?: root, maxDepth = 6, maxNodes = 60, includeInvisible = false)
        return ActionOutcome(true, "Entered ${inputText.length} character(s) into editable field", snapshot = postSnap)
    }

    private fun handleNavigate(args: JsonObject): ActionOutcome {
        val navAction = args["navigationAction"]?.jsonPrimitive?.contentOrNull?.lowercase().orEmpty()
        val globalAction = when (navAction) {
            "back" -> GLOBAL_ACTION_BACK
            "home" -> GLOBAL_ACTION_HOME
            "recents" -> GLOBAL_ACTION_RECENTS
            "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
            "quick_settings" -> GLOBAL_ACTION_QUICK_SETTINGS
            else -> return ActionOutcome(false, "Unsupported navigation action", "INVALID_ARGS", "Unknown navigationAction '$navAction'")
        }
        val ok = performGlobalAction(globalAction)
        if (!ok) {
            return ActionOutcome(false, "Navigation action '$navAction' failed", "NAVIGATION_FAILED", "Android returned false for global action '$navAction'.")
        }
        val postSnap = rootInActiveWindow?.let { captureSnapshot(it, maxDepth = 6, maxNodes = 60, includeInvisible = false) }
        return ActionOutcome(true, "Executed navigation action '$navAction'", snapshot = postSnap)
    }

    private fun handleWaitFor(args: JsonObject): ActionOutcome {
        val targetPkg = args["packageName"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        val pollMs = (args["pollIntervalMs"]?.jsonPrimitive?.intOrNull ?: 400).coerceIn(200, 2000).toLong()
        val waitTimeoutMs = (args["waitTimeoutMs"]?.jsonPrimitive?.intOrNull ?: 5000).coerceIn(500, 15000).toLong()
        val hasSelector = listOf("nodeId", "viewId", "text", "contentDescription")
            .any { !args[it]?.jsonPrimitive?.contentOrNull.isNullOrBlank() }

        val deadline = System.currentTimeMillis() + waitTimeoutMs
        while (System.currentTimeMillis() <= deadline) {
            if (stopRequested.get()) {
                return ActionOutcome(false, "Wait stopped by user", "STOPPED_BY_USER", "Automation was stopped by user.")
            }
            val currentRoot = rootInActiveWindow
            if (currentRoot != null) {
                val pkgMatches = targetPkg.isEmpty() || currentRoot.packageName?.toString() == targetPkg
                val nodeMatches = !hasSelector || findMatchingNode(currentRoot, args) != null
                if (pkgMatches && nodeMatches) {
                    val snap = captureSnapshot(currentRoot, maxDepth = 6, maxNodes = 80, includeInvisible = false)
                    return ActionOutcome(true, "Condition matched in ${snap.packageName ?: "active window"}", snapshot = snap)
                }
            }
            Thread.sleep(pollMs)
        }
        return ActionOutcome(
            succeeded = false,
            summary = "Timed out waiting for UI condition (${waitTimeoutMs}ms)",
            errorCode = "WAIT_TIMEOUT",
            errorMessage = "UI condition did not appear within ${waitTimeoutMs}ms.",
        )
    }

    private fun captureSnapshot(
        root: AccessibilityNodeInfo,
        maxDepth: Int,
        maxNodes: Int,
        includeInvisible: Boolean,
    ): UiWindowSnapshotDto {
        val nodes = mutableListOf<UiNodeSnapshotDto>()
        var truncated = false
        var redactedPasswords = 0

        fun visit(node: AccessibilityNodeInfo?, depth: Int, pathId: String) {
            if (node == null) return
            if (depth > maxDepth) {
                truncated = true
                return
            }
            if (nodes.size >= maxNodes) {
                truncated = true
                return
            }
            val visible = node.isVisibleToUser
            if (!includeInvisible && !visible) return

            val rect = Rect()
            node.getBoundsInScreen(rect)
            val isPassword = node.isPassword
            if (isPassword) redactedPasswords += 1
            val safeText = when {
                isPassword -> "[REDACTED]"
                else -> node.text?.toString()?.take(300)
            }
            val safeDesc = node.contentDescription?.toString()?.take(300)

            val actionNames = node.actionList.mapNotNull { action ->
                when (action.id) {
                    AccessibilityNodeInfo.ACTION_CLICK -> "click"
                    AccessibilityNodeInfo.ACTION_LONG_CLICK -> "long_click"
                    AccessibilityNodeInfo.ACTION_SCROLL_FORWARD -> "scroll_forward"
                    AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD -> "scroll_backward"
                    AccessibilityNodeInfo.ACTION_SET_TEXT -> "set_text"
                    AccessibilityNodeInfo.ACTION_FOCUS -> "focus"
                    else -> null
                }
            }.distinct()

            nodes.add(
                UiNodeSnapshotDto(
                    nodeId = pathId,
                    depth = depth,
                    className = node.className?.toString()?.substringAfterLast('.'),
                    viewId = node.viewIdResourceName,
                    text = safeText,
                    contentDescription = safeDesc,
                    clickable = node.isClickable,
                    editable = node.isEditable,
                    scrollable = node.isScrollable,
                    focusable = node.isFocusable,
                    focused = node.isFocused,
                    checked = node.isChecked,
                    enabled = node.isEnabled,
                    visible = visible,
                    isPassword = isPassword,
                    actions = actionNames,
                    bounds = UiBoundsDto(rect.left, rect.top, rect.right, rect.bottom),
                ),
            )

            for (i in 0 until node.childCount) {
                if (nodes.size >= maxNodes) {
                    truncated = true
                    break
                }
                visit(node.getChild(i), depth + 1, "$pathId.$i")
            }
        }

        visit(root, 0, "n0")
        return UiWindowSnapshotDto(
            observedAt = Instant.now().toString(),
            packageName = root.packageName?.toString(),
            windowTitle = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) root.paneTitle?.toString() else null,
            nodeCount = nodes.size,
            truncated = truncated,
            redactedPasswordNodes = redactedPasswords,
            nodes = nodes,
        )
    }

    private fun findMatchingNode(root: AccessibilityNodeInfo, args: JsonObject): AccessibilityNodeInfo? {
        val nodeId = args["nodeId"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        val viewId = args["viewId"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        val text = args["text"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        val contentDesc = args["contentDescription"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()

        if (nodeId.isNotEmpty()) {
            val resolved = resolveByPathId(root, nodeId)
            if (resolved != null) return resolved
        }

        if (viewId.isNotEmpty()) {
            val byId = root.findAccessibilityNodeInfosByViewId(viewId).firstOrNull { it.isVisibleToUser }
                ?: root.findAccessibilityNodeInfosByViewId(viewId).firstOrNull()
            if (byId != null) return byId
        }

        if (text.isNotEmpty()) {
            val exact = root.findAccessibilityNodeInfosByText(text).firstOrNull {
                !it.isPassword && it.text?.toString()?.equals(text, ignoreCase = true) == true
            }
            if (exact != null) return exact
            val contains = root.findAccessibilityNodeInfosByText(text).firstOrNull { !it.isPassword }
            if (contains != null) return contains
        }

        if (contentDesc.isNotEmpty()) {
            return findByContentDescription(root, contentDesc, maxDepth = 15)
        }

        return null
    }

    private fun resolveByPathId(root: AccessibilityNodeInfo, pathId: String): AccessibilityNodeInfo? {
        val parts = pathId.split('.')
        if (parts.isEmpty() || parts[0] != "n0") return null
        var current: AccessibilityNodeInfo? = root
        for (i in 1 until parts.size) {
            val idx = parts[i].toIntOrNull() ?: return null
            if (current == null || idx < 0 || idx >= current.childCount) return null
            current = current.getChild(idx)
        }
        return current
    }

    private fun findByContentDescription(
        node: AccessibilityNodeInfo?,
        target: String,
        maxDepth: Int,
        depth: Int = 0,
    ): AccessibilityNodeInfo? {
        if (node == null || depth > maxDepth) return null
        val desc = node.contentDescription?.toString().orEmpty()
        if (desc.equals(target, ignoreCase = true) || desc.contains(target, ignoreCase = true)) {
            return node
        }
        for (i in 0 until node.childCount) {
            val found = findByContentDescription(node.getChild(i), target, maxDepth, depth + 1)
            if (found != null) return found
        }
        return null
    }

    private fun findFirstScrollable(node: AccessibilityNodeInfo?, depth: Int = 0): AccessibilityNodeInfo? {
        if (node == null || depth > 12) return null
        if (node.isScrollable && node.isVisibleToUser) return node
        for (i in 0 until node.childCount) {
            val found = findFirstScrollable(node.getChild(i), depth + 1)
            if (found != null) return found
        }
        return null
    }

    private fun dispatchTapGesture(x: Float, y: Float): Boolean {
        val path = Path().apply { moveTo(x, y) }
        return dispatchStrokeGesture(path, durationMs = 80L)
    }

    private fun dispatchStrokeGesture(path: Path, durationMs: Long): Boolean {
        val stroke = GestureDescription.StrokeDescription(path, 0L, durationMs.coerceIn(50L, 1500L))
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        val latch = CountDownLatch(1)
        val completed = AtomicBoolean(false)
        val dispatched = dispatchGesture(
            gesture,
            object : GestureResultCallback() {
                override fun onCompleted(gestureDescription: GestureDescription?) {
                    completed.set(true)
                    latch.countDown()
                }

                override fun onCancelled(gestureDescription: GestureDescription?) {
                    completed.set(false)
                    latch.countDown()
                }
            },
            null,
        )
        if (!dispatched) return false
        latch.await(durationMs + 2_000L, TimeUnit.MILLISECONDS)
        return completed.get()
    }

    companion object {
        private val instanceRef = AtomicReference<AtaxAccessibilityService?>(null)
        private val serviceRunning = AtomicBoolean(false)
        private val stopRequested = AtomicBoolean(false)
        private val revokedAtRef = AtomicReference<String?>(null)

        @Volatile
        var onStateChangedListener: ((running: Boolean, revokedAt: String?) -> Unit)? = null

        fun currentInstance(): AtaxAccessibilityService? = instanceRef.get()

        fun isServiceRunning(): Boolean = serviceRunning.get() && instanceRef.get() != null

        fun lastRevokedAt(): String? = revokedAtRef.get()

        fun requestStopActiveOperations() {
            stopRequested.set(true)
        }

        /**
         * Reads the official Android Accessibility Settings state for this service.
         * Never attempts to modify Settings.Secure; read-only verification only.
         */
        fun isEnabledInSettings(context: Context): Boolean {
            val enabledServices = runCatching {
                Settings.Secure.getString(
                    context.applicationContext.contentResolver,
                    Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
                )
            }.getOrNull().orEmpty()
            if (enabledServices.isBlank()) return false
            val expected = ComponentName(context.applicationContext, AtaxAccessibilityService::class.java)
            val expectedFlat = expected.flattenToString()
            val expectedShort = expected.flattenToShortString()
            return enabledServices.split(':').any { token ->
                val clean = token.trim()
                clean.equals(expectedFlat, ignoreCase = true) || clean.equals(expectedShort, ignoreCase = true)
            }
        }

        fun buildOpenAccessibilitySettingsIntent(): Intent =
            Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
    }
}
