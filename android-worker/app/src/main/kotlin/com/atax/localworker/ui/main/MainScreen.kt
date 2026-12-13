package com.atax.localworker.ui.main

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation3.runtime.NavKey
import com.atax.localworker.R
import com.atax.localworker.accessibility.AtaxAccessibilityService
import com.atax.localworker.message.RichMessageBody
import com.atax.localworker.model.AndroidAutomationUiState
import com.atax.localworker.model.PairingState
import com.atax.localworker.model.RemoteMessageContentFormats
import com.atax.localworker.model.PendingAppInstallState
import com.atax.localworker.model.RemoteMessageDto
import com.atax.localworker.model.WorkerRuntimeStatus
import com.atax.localworker.model.WorkerSnapshot
import com.atax.localworker.ui.theme.ATAXWorkerTheme

@Composable
fun MainScreen(
    @Suppress("UNUSED_PARAMETER") onItemClick: (NavKey) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val viewModel: MainScreenViewModel = viewModel(factory = MainScreenViewModel.Factory(context))
    val runtime by viewModel.runtimeSnapshot.collectAsStateWithLifecycle()
    val pairing by viewModel.pairingState.collectAsStateWithLifecycle()
    val form by viewModel.formState.collectAsStateWithLifecycle()
    val messages by viewModel.messages.collectAsStateWithLifecycle()
    val pendingAppInstall by viewModel.pendingAppInstall.collectAsStateWithLifecycle()
    val automationState by viewModel.automationState.collectAsStateWithLifecycle()

    val notificationPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission(),
    ) {
        viewModel.startOrPairWorker()
    }

    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                viewModel.onResumeRefresh()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    MainScreenContent(
        runtime = runtime,
        pairing = pairing,
        form = form,
        modifier = modifier,
        onWorkerIdChange = viewModel::updateWorkerId,
        onServerUrlsChange = viewModel::updateServerUrlsText,
        onTokenChange = viewModel::updateToken,
        onToggleShowToken = viewModel::toggleShowToken,
        onToggleManualTokenSection = viewModel::toggleManualTokenSection,
        onAutoStartChange = viewModel::updateAutoStartOnBoot,
        onSaveConfig = { viewModel.saveConfig(showBanner = true) },
        onTestConnection = viewModel::testConnection,
        onStartOrPairClick = {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            ) {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            } else {
                viewModel.startOrPairWorker()
            }
        },
        onOpenPairBrowser = { url ->
            runCatching {
                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
            }
        },
        onCancelPairing = viewModel::cancelPairing,
        onRePairDevice = viewModel::rePairDevice,
        onGracefulStopClick = viewModel::gracefulStopWorker,
        onForceStopClick = viewModel::forceStopWorker,
        onRequestUnrestrictedBattery = {
            runCatching {
                val intent = Intent(
                    Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:${context.packageName}"),
                )
                context.startActivity(intent)
            }
        },
        messages = messages,
        pendingAppInstall = pendingAppInstall,
        automationState = automationState,
        onSelectTab = viewModel::selectTab,
        onOpenAccessibilitySettings = {
            runCatching {
                context.startActivity(AtaxAccessibilityService.buildOpenAccessibilitySettingsIntent())
            }
        },
        onStopAutomation = viewModel::stopAutomation,
        onResumeAutomation = viewModel::resumeAutomation,
        onRefreshAutomation = viewModel::refreshAutomationState,
        onApproveConfirmation = viewModel::approveConfirmation,
        onDenyConfirmation = viewModel::denyConfirmation,
        onAppSearchQueryChange = viewModel::updateAppSearchQuery,
        onLaunchInstalledApp = viewModel::launchInstalledAppLocally,
        onMessageDraftChange = viewModel::updateMessageDraft,
        onSendMessage = viewModel::sendMessageReply,
        onRefreshMessages = viewModel::refreshMessages,
        onInstallPendingApp = viewModel::installPendingApp,
        onDismissPendingApp = viewModel::dismissPendingAppInstall,
        onClearLogs = viewModel::clearLogs,
    )
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun MainScreenContent(
    runtime: WorkerSnapshot,
    pairing: PairingState,
    form: WorkerFormState,
    modifier: Modifier = Modifier,
    onWorkerIdChange: (String) -> Unit = {},
    onServerUrlsChange: (String) -> Unit = {},
    onTokenChange: (String) -> Unit = {},
    onToggleShowToken: () -> Unit = {},
    onToggleManualTokenSection: () -> Unit = {},
    onAutoStartChange: (Boolean) -> Unit = {},
    onSaveConfig: () -> Unit = {},
    onTestConnection: () -> Unit = {},
    onStartOrPairClick: () -> Unit = {},
    onOpenPairBrowser: (String) -> Unit = {},
    onCancelPairing: () -> Unit = {},
    onRePairDevice: () -> Unit = {},
    onGracefulStopClick: () -> Unit = {},
    onForceStopClick: () -> Unit = {},
    onRequestUnrestrictedBattery: () -> Unit = {},
    messages: List<RemoteMessageDto> = emptyList(),
    pendingAppInstall: PendingAppInstallState? = null,
    automationState: AndroidAutomationUiState = AndroidAutomationUiState(),
    onSelectTab: (Int) -> Unit = {},
    onOpenAccessibilitySettings: () -> Unit = {},
    onStopAutomation: () -> Unit = {},
    onResumeAutomation: () -> Unit = {},
    onRefreshAutomation: () -> Unit = {},
    onApproveConfirmation: (String) -> Unit = {},
    onDenyConfirmation: (String) -> Unit = {},
    onAppSearchQueryChange: (String) -> Unit = {},
    onLaunchInstalledApp: (String) -> Unit = {},
    onMessageDraftChange: (String) -> Unit = {},
    onSendMessage: () -> Unit = {},
    onRefreshMessages: () -> Unit = {},
    onInstallPendingApp: () -> Unit = {},
    onDismissPendingApp: () -> Unit = {},
    onClearLogs: () -> Unit = {},
) {
    val isActive = runtime.status != WorkerRuntimeStatus.STOPPED &&
        runtime.status != WorkerRuntimeStatus.ERROR
    val isBusy = runtime.status == WorkerRuntimeStatus.RUNNING_JOB || runtime.draining

    Scaffold(
        modifier = modifier.fillMaxSize(),
        topBar = {
            CenterAlignedTopAppBar(
                title = {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(
                            text = stringResource(R.string.app_name),
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            text = "Zero-Polling Supabase Realtime Node",
                            style = MaterialTheme.typography.labelSmall,
                        )
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.primaryContainer,
                    titleContentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                ),
            )
        },
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
        ) {
            TabRow(selectedTabIndex = form.selectedTab) {
                Tab(
                    selected = form.selectedTab == 0,
                    onClick = { onSelectTab(0) },
                    text = { Text("Worker") },
                )
                Tab(
                    selected = form.selectedTab == 1,
                    onClick = { onSelectTab(1) },
                    text = {
                        Text(
                            if (messages.isNotEmpty()) "Messages (${messages.size})" else "Messages",
                        )
                    },
                )
                Tab(
                    selected = form.selectedTab == 2,
                    onClick = { onSelectTab(2) },
                    text = {
                        val badge = when {
                            automationState.pendingConfirmation != null -> "!"
                            automationState.activeAction != null -> "•"
                            else -> ""
                        }
                        Text("Automation$badge")
                    },
                )
            }

            if (pendingAppInstall != null) {
                PendingAppInstallBanner(
                    install = pendingAppInstall,
                    onInstallClick = onInstallPendingApp,
                    onDismissClick = onDismissPendingApp,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
                )
            }

            if (form.selectedTab == 1) {
                MessageBoardTab(
                    messages = messages,
                    draft = form.messageDraft,
                    sending = form.sendingMessage,
                    statusMessage = form.messageStatus,
                    hasSavedToken = form.token.isNotBlank(),
                    onDraftChange = onMessageDraftChange,
                    onSendClick = onSendMessage,
                    onRefreshClick = onRefreshMessages,
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                )
            } else if (form.selectedTab == 2) {
                AutomationTab(
                    state = automationState,
                    workerId = form.workerId,
                    appSearchQuery = form.appSearchQuery,
                    statusBanner = form.automationBanner,
                    onOpenAccessibilitySettings = onOpenAccessibilitySettings,
                    onStopAutomation = onStopAutomation,
                    onResumeAutomation = onResumeAutomation,
                    onRefreshAutomation = onRefreshAutomation,
                    onApproveConfirmation = onApproveConfirmation,
                    onDenyConfirmation = onDenyConfirmation,
                    onAppSearchQueryChange = onAppSearchQueryChange,
                    onLaunchApp = onLaunchInstalledApp,
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                )
            } else {
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState())
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
            StatusCard(
                runtime = runtime,
                pairing = pairing,
                hasSavedToken = form.token.isNotBlank(),
                isActive = isActive,
                isBusy = isBusy,
                testingConnection = form.testingConnection,
                onStartOrPairClick = onStartOrPairClick,
                onOpenPairBrowser = onOpenPairBrowser,
                onCancelPairing = onCancelPairing,
                onGracefulStopClick = onGracefulStopClick,
                onForceStopClick = onForceStopClick,
                onTestConnection = onTestConnection,
            )

            val bannerMsg = pairing.error ?: form.statusBanner
            val bannerIsError = pairing.error != null || form.statusIsError
            bannerMsg?.let { msg ->
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = if (bannerIsError) {
                        MaterialTheme.colorScheme.errorContainer
                    } else {
                        MaterialTheme.colorScheme.secondaryContainer
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = msg,
                        color = if (bannerIsError) {
                            MaterialTheme.colorScheme.onErrorContainer
                        } else {
                            MaterialTheme.colorScheme.onSecondaryContainer
                        },
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(12.dp),
                    )
                }
            }

            FleetCard(runtime = runtime)

            ConfigurationCard(
                form = form,
                onWorkerIdChange = onWorkerIdChange,
                onServerUrlsChange = onServerUrlsChange,
                onTokenChange = onTokenChange,
                onToggleShowToken = onToggleShowToken,
                onToggleManualTokenSection = onToggleManualTokenSection,
                onAutoStartChange = onAutoStartChange,
                onSaveConfig = onSaveConfig,
                onRePairDevice = onRePairDevice,
                onRequestUnrestrictedBattery = onRequestUnrestrictedBattery,
            )

            LogConsoleCard(
                logs = runtime.logs,
                onClearLogs = onClearLogs,
            )

            Spacer(modifier = Modifier.height(16.dp))
                }
            }
        }
    }
}

@Composable
private fun PendingAppInstallBanner(
    install: PendingAppInstallState,
    onInstallClick: () -> Unit,
    onDismissClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Card(
        modifier = modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.tertiaryContainer),
    ) {
        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                text = "ATAX App Install: ${install.appName}${install.versionName?.let { " v$it" } ?: ""}",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onTertiaryContainer,
            )
            val detail = when (install.status) {
                "downloading" -> "Downloading and verifying APK…"
                "error" -> "Install failed: ${install.error ?: "unknown error"}"
                else -> install.notes?.ifBlank { null } ?: "Ready to install via Android system installer."
            }
            Text(
                text = detail,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onTertiaryContainer,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (install.status == "ready") {
                    Button(onClick = onInstallClick) {
                        Text("Install Now")
                    }
                }
                OutlinedButton(onClick = onDismissClick) {
                    Text("Dismiss")
                }
            }
        }
    }
}

@Composable
private fun MessageBoardTab(
    messages: List<RemoteMessageDto>,
    draft: String,
    sending: Boolean,
    statusMessage: String?,
    hasSavedToken: Boolean,
    onDraftChange: (String) -> Unit,
    onSendClick: () -> Unit,
    onRefreshClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier.padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "Message Board",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = "Rolling 30-day history · older messages clear automatically",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            OutlinedButton(onClick = onRefreshClick, enabled = hasSavedToken) {
                Text("Refresh")
            }
        }

        statusMessage?.let { msg ->
            Text(
                text = msg,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
            )
        }

        Column(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (!hasSavedToken) {
                Text(
                    text = "Pair this device on the Worker tab to receive messages from ATAX MCP agents and reply back.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else if (messages.isEmpty()) {
                Text(
                    text = "No messages in the last 30 days. Messages sent by ATAX MCP agents appear here.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                messages.forEach { msg ->
                    val isSelf = msg.senderType == "device_user"
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = if (isSelf) {
                            MaterialTheme.colorScheme.primaryContainer
                        } else {
                            MaterialTheme.colorScheme.surfaceVariant
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier.padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = if (isSelf) "You" else msg.senderLabel.ifBlank { "ATAX Agent" },
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = FontWeight.SemiBold,
                                )
                                msg.createdAt?.take(16)?.replace("T", " ")?.let { ts ->
                                    Text(
                                        text = ts,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                            val resolvedFormat = RemoteMessageContentFormats.normalize(
                                msg.contentFormat.takeIf { it != RemoteMessageContentFormats.PLAIN_TEXT }
                                    ?: msg.metadata?.get("contentFormat")?.toString()?.trim('"'),
                            )
                            RichMessageBody(
                                body = msg.body,
                                contentFormat = resolvedFormat,
                                textColor = if (isSelf) {
                                    MaterialTheme.colorScheme.onPrimaryContainer
                                } else {
                                    MaterialTheme.colorScheme.onSurface
                                },
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }
                }
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedTextField(
                value = draft,
                onValueChange = onDraftChange,
                placeholder = { Text("Reply to ATAX MCP agents…") },
                enabled = hasSavedToken && !sending,
                modifier = Modifier.weight(1f),
                maxLines = 3,
            )
            Button(
                onClick = onSendClick,
                enabled = hasSavedToken && !sending && draft.trim().isNotEmpty(),
            ) {
                Text(if (sending) "…" else "Send")
            }
        }
    }
}

@Composable
private fun StatusCard(
    runtime: WorkerSnapshot,
    pairing: PairingState,
    hasSavedToken: Boolean,
    isActive: Boolean,
    isBusy: Boolean,
    testingConnection: Boolean,
    onStartOrPairClick: () -> Unit,
    onOpenPairBrowser: (String) -> Unit,
    onCancelPairing: () -> Unit,
    onGracefulStopClick: () -> Unit,
    onForceStopClick: () -> Unit,
    onTestConnection: () -> Unit,
) {
    val badgeColor = when {
        pairing.pairingActive -> Color(0xFF0B63CE)
        runtime.status == WorkerRuntimeStatus.CONNECTED_IDLE -> Color(0xFF1B7F4B)
        runtime.status == WorkerRuntimeStatus.RUNNING_JOB -> Color(0xFF0B63CE)
        runtime.status == WorkerRuntimeStatus.DRAINING ||
            runtime.status == WorkerRuntimeStatus.STARTING ||
            runtime.status == WorkerRuntimeStatus.RECONNECTING -> Color(0xFFB26A00)
        runtime.status == WorkerRuntimeStatus.ERROR -> MaterialTheme.colorScheme.error
        else -> MaterialTheme.colorScheme.outline
    }

    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Surface(
                    color = badgeColor,
                    shape = RoundedCornerShape(999.dp),
                ) {
                    Text(
                        text = if (pairing.pairingActive) "Waiting for Approval…" else runtime.status.label,
                        color = Color.White,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
                    )
                }
                Text(
                    text = runtime.eventMode,
                    style = MaterialTheme.typography.labelSmall,
                    fontFamily = FontFamily.Monospace,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            if (pairing.pairingActive) {
                pairing.userCode?.let { code ->
                    Surface(
                        color = MaterialTheme.colorScheme.primaryContainer,
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier.padding(12.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            Text(
                                text = "PAIRING CODE",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onPrimaryContainer,
                            )
                            Text(
                                text = code,
                                style = MaterialTheme.typography.headlineSmall,
                                fontFamily = FontFamily.Monospace,
                                fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.onPrimaryContainer,
                            )
                        }
                    }
                }
                pairing.statusMessage?.let { msg ->
                    Text(
                        text = msg,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    pairing.verificationUrl?.let { url ->
                        Button(
                            onClick = { onOpenPairBrowser(url) },
                            modifier = Modifier.weight(1f),
                        ) {
                            Text("Open Approval Page")
                        }
                    }
                    OutlinedButton(onClick = onCancelPairing) {
                        Text("Cancel")
                    }
                }
                return@Column
            }

            if (!isActive && !hasSavedToken) {
                Text(
                    text = "Ready to pair with your ATAX account. Tap below to generate a pairing code for this device, then approve it in ATAX Settings or via an ATAX MCP client.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            if (runtime.workerId.isNotBlank()) {
                Text(
                    text = "Worker ID: ${runtime.workerId}",
                    style = MaterialTheme.typography.titleSmall,
                    fontFamily = FontFamily.Monospace,
                )
            }

            runtime.activeServerUrl?.let { url ->
                Text(
                    text = "Active Worker: $url",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            if (runtime.currentJobId != null) {
                HorizontalDivider()
                Text(
                    text = "Job ${runtime.currentJobId} · ${runtime.currentRepoName ?: ""}",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.primary,
                )
                runtime.currentStepName?.let { step ->
                    Text(
                        text = "Step: $step",
                        style = MaterialTheme.typography.bodySmall,
                        fontFamily = FontFamily.Monospace,
                    )
                }
            }

            runtime.errorMessage?.let { err ->
                Text(
                    text = err,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (!isActive) {
                    Button(
                        onClick = onStartOrPairClick,
                        modifier = Modifier.weight(1f),
                    ) {
                        Text(if (hasSavedToken) "Start Worker" else "Pair & Start Automatically")
                    }
                    if (hasSavedToken) {
                        OutlinedButton(
                            onClick = onTestConnection,
                            enabled = !testingConnection,
                        ) {
                            Text(if (testingConnection) "Testing…" else "Test Fleet")
                        }
                    }
                } else {
                    Button(
                        onClick = onGracefulStopClick,
                        enabled = !runtime.draining,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = MaterialTheme.colorScheme.secondary,
                        ),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text(if (runtime.draining) "Draining Active Task…" else "Graceful Stop")
                    }
                    if (isBusy) {
                        OutlinedButton(onClick = onForceStopClick) {
                            Text("Force Stop")
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FleetCard(runtime: WorkerSnapshot) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "ATAX Cloudflare Fleet (${runtime.fleetUrls.size})",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = "Synced dynamically from Supabase public.atax_workers via Realtime SSE push events.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                runtime.fleetUrls.forEach { url ->
                    val label = url.removePrefix("https://")
                    AssistChip(
                        onClick = {},
                        label = {
                            Text(
                                text = if (url == runtime.activeServerUrl) "● $label" else label,
                                fontFamily = FontFamily.Monospace,
                                style = MaterialTheme.typography.labelSmall,
                            )
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun ConfigurationCard(
    form: WorkerFormState,
    onWorkerIdChange: (String) -> Unit,
    onServerUrlsChange: (String) -> Unit,
    onTokenChange: (String) -> Unit,
    onToggleShowToken: () -> Unit,
    onToggleManualTokenSection: () -> Unit,
    onAutoStartChange: (Boolean) -> Unit,
    onSaveConfig: () -> Unit,
    onRePairDevice: () -> Unit,
    onRequestUnrestrictedBattery: () -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = "Device & Fleet Settings",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
            )

            OutlinedTextField(
                value = form.workerId,
                onValueChange = onWorkerIdChange,
                label = { Text("Worker ID") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )

            OutlinedTextField(
                value = form.serverUrlsText,
                onValueChange = onServerUrlsChange,
                label = { Text("Seed ATAX Worker URLs (comma-separated)") },
                minLines = 2,
                maxLines = 3,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                modifier = Modifier.fillMaxWidth(),
            )

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Auto-start on boot", style = MaterialTheme.typography.bodyMedium)
                    Text(
                        text = "Rejoins ATAX automatically after phone reboot.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Spacer(modifier = Modifier.width(12.dp))
                Switch(
                    checked = form.autoStartOnBoot,
                    onCheckedChange = onAutoStartChange,
                )
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Background execution", style = MaterialTheme.typography.bodyMedium)
                    Text(
                        text = if (form.ignoringBatteryOptimizations) {
                            "Unrestricted (Doze exempt)"
                        } else {
                            "Battery optimized (may sleep SSE)"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (!form.ignoringBatteryOptimizations) {
                    OutlinedButton(onClick = onRequestUnrestrictedBattery) {
                        Text("Allow")
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedButton(
                    onClick = onSaveConfig,
                    modifier = Modifier.weight(1f),
                ) {
                    Text("Save")
                }
                OutlinedButton(
                    onClick = onRePairDevice,
                    modifier = Modifier.weight(1f),
                ) {
                    Text("Re-pair Device")
                }
            }

            TextButton(onClick = onToggleManualTokenSection) {
                Text(if (form.showManualTokenSection) "Hide Manual Token Override" else "Advanced: Enter Token Manually")
            }

            if (form.showManualTokenSection) {
                OutlinedTextField(
                    value = form.token,
                    onValueChange = onTokenChange,
                    label = { Text("Manual ATAX Worker Token (Optional)") },
                    singleLine = true,
                    visualTransformation = if (form.showToken) {
                        VisualTransformation.None
                    } else {
                        PasswordVisualTransformation()
                    },
                    trailingIcon = {
                        TextButton(onClick = onToggleShowToken) {
                            Text(if (form.showToken) "Hide" else "Show")
                        }
                    },
                    supportingText = {
                        Text("Stored locally via Android Keystore AES-256-GCM.")
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

@Composable
private fun LogConsoleCard(
    logs: List<String>,
    onClearLogs: () -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = "Worker Logs (${logs.size})",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                TextButton(onClick = onClearLogs) {
                    Text("Clear")
                }
            }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 140.dp, max = 260.dp)
                    .background(Color(0xFF11161C), RoundedCornerShape(8.dp))
                    .verticalScroll(rememberScrollState())
                    .padding(10.dp),
            ) {
                val text = if (logs.isEmpty()) {
                    "Tap 'Pair & Start Automatically' to fetch a scoped token via your ATAX account and go online."
                } else {
                    logs.takeLast(120).joinToString("\n")
                }
                Text(
                    text = text,
                    color = Color(0xFFD9E4EE),
                    fontFamily = FontFamily.Monospace,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
    }
}

@Preview(showBackground = true)
@Composable
private fun MainScreenPreview() {
    ATAXWorkerTheme {
        MainScreenContent(
            runtime = WorkerSnapshot(
                status = WorkerRuntimeStatus.CONNECTED_IDLE,
                workerId = "pixel-8-android-arm64-v8a",
                activeServerUrl = "https://atax.dextro1n1laevo.workers.dev",
                eventMode = "supabase_realtime",
                logs = listOf("21:55:00  Subscribed to Realtime events via https://atax.dextro1n1laevo.workers.dev"),
            ),
            pairing = PairingState(),
            form = WorkerFormState(
                workerId = "pixel-8-android-arm64-v8a",
                token = "demo-token",
            ),
        )
    }
}
