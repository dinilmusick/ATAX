package com.atax.localworker.network

import org.junit.Assert.assertEquals
import org.junit.Test

class FleetRouterTest {

    @Test
    fun fleetRouter_rotatesDiscoveredAndHandlesDynamicUpdates() {
        val router = FleetRouter(
            listOf(
                "https://worker-a.workers.dev",
                "https://worker-b.workers.dev",
            ),
        )

        assertEquals(
            listOf("https://worker-a.workers.dev", "https://worker-b.workers.dev"),
            router.orderedCandidates(rotate = true),
        )
        assertEquals(
            listOf("https://worker-b.workers.dev", "https://worker-a.workers.dev"),
            router.orderedCandidates(rotate = true),
        )

        router.mergeFleet(listOf("https://worker-c.workers.dev", "https://worker-a.workers.dev"))
        assertEquals(
            listOf(
                "https://worker-a.workers.dev",
                "https://worker-b.workers.dev",
                "https://worker-c.workers.dev",
            ),
            router.snapshotUrls(),
        )

        router.markSuccess("https://worker-c.workers.dev")
        assertEquals("https://worker-c.workers.dev", router.currentActiveUrl())
        assertEquals("https://worker-c.workers.dev", router.orderedCandidates(rotate = false).first())

        router.addOrUpdateUrl("https://worker-c.workers.dev", "disabled")
        assertEquals("https://worker-a.workers.dev", router.currentActiveUrl())
        assertEquals("https://worker-c.workers.dev", router.snapshotUrls().last())
    }
}
