package com.atax.localworker.ui.main

import com.atax.localworker.model.DEFAULT_ATAX_FLEET_URLS
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class MainScreenViewModelTest {

    @Test
    fun defaultFormState_usesMultiWorkerSeedFleet() {
        val state = WorkerFormState()
        assertEquals(DEFAULT_ATAX_FLEET_URLS.joinToString(","), state.serverUrlsText)
        assertFalse(state.autoStartOnBoot)
        assertFalse(state.testingConnection)
    }
}
