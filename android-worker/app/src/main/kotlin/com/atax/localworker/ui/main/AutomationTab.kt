package com.atax.localworker.ui.main

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.atax.localworker.model.AndroidAutomationUiState
import com.atax.localworker.model.AndroidCommandStatuses
import com.atax.localworker.model.PendingConfirmationRequest

@Composable
internal fun AutomationTab(
    state: AndroidAutomationUiState,
    workerId: String,
    appSearchQuery: String,
    statusBanner: String?,
    onOpenAccessibilitySettings: () -> Unit,
    onStopAutomation: () -> Unit,
    onResumeAutomation: () -> Unit,
    onRefreshAutomation: () -> Unit,
    onApproveConfirmation: (String) -> Unit,
    onDenyConfirmation: (String) -> Unit,
    onAppSearchQueryChange: (String) -> Unit,
    onLaunchApp: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        statusBanner?.let { banner ->
            Surface(
                shape = RoundedCornerShape(10.dp),
                color = MaterialTheme.colorScheme.secondaryContainer,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = banner,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSecondaryContainer,
                    modifier = Modifier.padding(12.dp),
                )
            }
        }

        state.pendingConfirmation?.let { req ->
            PendingConfirmationCard(
                request = req,
                onApprove = { onApproveConfirmation(req.commandId) },
                onDeny = { onDenyConfirmation(req.commandId) },
            )
        }

        // Accessibility & Service Status Card
        Card(
            modifier = Modifier.fillMaxWidth(),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        ) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "Phone Automation & Accessibility",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                    TextButton(onClick = onRefreshAutomation) {
                        Text("Refresh")
                    }
                }

                val statusLabel = when {
                    state.automationStoppedByUser -> "Paused by user"
                    state.accessibilityEnabled && state.accessibilityServiceRunning -> "Accessibility Enabled · Active"
                    state.accessibilityEnabled -> "Enabled in Settings · Connecting"
                    state.accessibilityRevokedAt != null -> "Accessibility Revoked"
                    else -> "Accessibility Disabled (Default)"
                }
                val badgeBg = when {
                    state.automationStoppedByUser -> MaterialTheme.colorScheme.errorContainer
                    state.accessibilityEnabled && state.accessibilityServiceRunning -> MaterialTheme.colorScheme.primaryContainer
                    else -> MaterialTheme.colorScheme.surfaceVariant
                }
                val badgeFg = when {
                    state.automationStoppedByUser -> MaterialTheme.colorScheme.onErrorContainer
                    state.accessibilityEnabled && state.accessibilityServiceRunning -> MaterialTheme.colorScheme.onPrimaryContainer
                    else -> MaterialTheme.colorScheme.onSurfaceVariant
                }

                Surface(shape = RoundedCornerShape(8.dp), color = badgeBg) {
                    Text(
                        text = statusLabel,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = badgeFg,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    )
                }

                Text(
                    text = "Worker ID: $workerId",
                    style = MaterialTheme.typography.labelSmall,
                    fontFamily = FontFamily.Monospace,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )

                state.activeAction?.let { active ->
                    Surface(
                        shape = RoundedCornerShape(8.dp),
                        color = MaterialTheme.colorScheme.tertiaryContainer,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = "Running operation: $active (${state.activeSummary ?: "in progress"})",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onTertiaryContainer,
                            modifier = Modifier.padding(10.dp),
                        )
                    }
                }

                state.lastError?.let { err ->
                    Text(
                        text = "Last notice: $err",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Button(
                        onClick = onOpenAccessibilitySettings,
                        modifier = Modifier.weight(1f),
                    ) {
                        Text(if (state.accessibilityEnabled) "Accessibility Settings" else "Open Accessibility Settings")
                    }
                    if (state.automationStoppedByUser) {
                        OutlinedButton(
                            onClick = onResumeAutomation,
                            modifier = Modifier.weight(1f),
                        ) {
                            Text("Resume Automation")
                        }
                    } else {
                        OutlinedButton(
                            onClick = onStopAutomation,
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
                            modifier = Modifier.weight(1f),
                        ) {
                            Text("Stop Automation")
                        }
                    }
                }
            }
        }

        // Mandatory Consent & Privacy Disclosure Card
        Card(
            modifier = Modifier.fillMaxWidth(),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLowest),
        ) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = "Privacy & Accessibility Disclosure",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = "• Optional & off by default: ATAX Remote Automation stays disabled until you manually enable \"ATAX Remote Automation\" in Android Accessibility Settings.\n" +
                        "• What it enables: Inspecting visible UI hierarchy/labels and performing typed user-directed actions (tap, focus, scroll, swipe, text input, navigation) requested through your authenticated ATAX account.\n" +
                        "• Data shared with ATAX: Only the structured UI snapshot or execution receipt for commands you request is sent to your ATAX backend (with bounded 1-hour retention). Password fields are automatically redacted, and system permission/security settings screens are blocked.\n" +
                        "• Full control: Tap \"Stop Automation\" here or in the persistent notification to pause immediately, or disable the service anytime in Android Accessibility Settings.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        // Installed Launchable Apps Card
        Card(
            modifier = Modifier.fillMaxWidth(),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        ) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "Installed Launchable Apps (${state.installedAppCount})",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                OutlinedTextField(
                    value = appSearchQuery,
                    onValueChange = onAppSearchQueryChange,
                    label = { Text("Filter by app name or package") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                val q = appSearchQuery.trim().lowercase()
                val visibleApps = state.installedApps.filter { app ->
                    q.isEmpty() || app.label.lowercase().contains(q) || app.packageName.lowercase().contains(q)
                }.take(25)

                if (visibleApps.isEmpty()) {
                    Text(
                        text = if (state.installedApps.isEmpty()) {
                            "No launchable apps loaded yet. Tap Refresh above."
                        } else {
                            "No apps match \"$appSearchQuery\"."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    visibleApps.forEachIndexed { idx, app ->
                        if (idx > 0) HorizontalDivider()
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 4.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = app.label,
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = FontWeight.Medium,
                                )
                                Text(
                                    text = buildString {
                                        append(app.packageName)
                                        app.versionName?.takeIf { it.isNotBlank() }?.let { append(" · v$it") }
                                    },
                                    style = MaterialTheme.typography.labelSmall,
                                    fontFamily = FontFamily.Monospace,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            OutlinedButton(onClick = { onLaunchApp(app.packageName) }) {
                                Text("Launch")
                            }
                        }
                    }
                    if (state.installedAppCount > visibleApps.size && q.isEmpty()) {
                        Text(
                            text = "Showing first ${visibleApps.size} of ${state.installedAppCount} apps. Filter above to find more.",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }

        // Recent Automation Commands & Results Card
        Card(
            modifier = Modifier.fillMaxWidth(),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        ) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "Recent Automation Commands (${state.recentCommands.size})",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                if (state.recentCommands.isEmpty()) {
                    Text(
                        text = "No remote automation commands have run in this session yet.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    state.recentCommands.take(15).forEachIndexed { idx, rec ->
                        if (idx > 0) HorizontalDivider()
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 4.dp),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = "${rec.action} · ${rec.status}",
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    color = when (rec.status) {
                                        AndroidCommandStatuses.SUCCEEDED -> MaterialTheme.colorScheme.primary
                                        AndroidCommandStatuses.FAILED,
                                        AndroidCommandStatuses.CANCELLED,
                                        AndroidCommandStatuses.EXPIRED -> MaterialTheme.colorScheme.error
                                        else -> MaterialTheme.colorScheme.tertiary
                                    },
                                )
                                Text(
                                    text = rec.commandId,
                                    style = MaterialTheme.typography.labelSmall,
                                    fontFamily = FontFamily.Monospace,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            Text(
                                text = rec.summary,
                                style = MaterialTheme.typography.bodySmall,
                            )
                        }
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(12.dp))
    }
}

@Composable
private fun PendingConfirmationCard(
    request: PendingConfirmationRequest,
    onApprove: () -> Unit,
    onDeny: () -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "Confirm Sensitive Automation Action",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onErrorContainer,
            )
            Text(
                text = "Action: ${request.action} (requested by ${request.requestedBy})",
                style = MaterialTheme.typography.bodySmall,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onErrorContainer,
            )
            Text(
                text = request.reason,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onErrorContainer,
            )
            Text(
                text = request.summary,
                style = MaterialTheme.typography.labelSmall,
                fontFamily = FontFamily.Monospace,
                color = MaterialTheme.colorScheme.onErrorContainer,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(onClick = onApprove) {
                    Text("Approve")
                }
                OutlinedButton(onClick = onDeny) {
                    Text("Deny")
                }
            }
        }
    }
}
