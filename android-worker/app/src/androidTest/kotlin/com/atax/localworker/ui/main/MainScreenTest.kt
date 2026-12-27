package com.atax.localworker.ui.main

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import com.atax.localworker.model.WorkerRuntimeStatus
import com.atax.localworker.model.WorkerSnapshot
import org.junit.Before
import org.junit.Rule
import org.junit.Test

class MainScreenTest {

    @get:Rule
    val composeTestRule = createAndroidComposeRule<ComponentActivity>()

    @Before
    fun setup() {
        composeTestRule.setContent {
            MainScreenContent(
                runtime = WorkerSnapshot(
                    status = WorkerRuntimeStatus.CONNECTED_IDLE,
                    workerId = "phone-android-arm64",
                    activeServerUrl = "https://atax.dextro1n1laevo.workers.dev",
                    eventMode = "supabase_realtime",
                ),
                pairing = com.atax.localworker.model.PairingState(),
                form = WorkerFormState(workerId = "phone-android-arm64", token = "test-tok"),
            )
        }
    }

    @Test
    fun activeWorkerStatusAndGracefulStopAreDisplayed() {
        composeTestRule.onNodeWithText("Online · Idle (Realtime SSE)").assertExists()
        composeTestRule.onNodeWithText("Graceful Stop").assertExists()
    }
}
