package com.atax.localworker.worker

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserRuntimeBridgeTest {

    @Test
    fun advertisesAndroidBrowserCapabilitiesAndFencesStaleEpochs() {
        val bridge = BrowserRuntimeBridge(workerId = "android-pixel-1", maxConcurrentSessions = 2)
        val hb = bridge.heartbeat()
        assertEquals("android", hb.capabilities.platform)
        assertTrue(hb.capabilities.engines.contains("webview"))
        assertTrue(hb.capabilities.liveView)
        assertTrue(hb.capabilities.inputControl)
        assertEquals(0, hb.activeSessions)

        val session = bridge.createSession("bsess_1", "https://example.com", leaseEpoch = 2)
        assertEquals(1, bridge.heartbeat().activeSessions)

        val fenced = bridge.navigate(session.providerSessionId, "cmd_1", leaseEpoch = 1, url = "https://example.org")
        assertFalse(fenced.ok)
        assertTrue(fenced.error?.contains("fenced") == true)

        val ssrf = bridge.navigate(session.providerSessionId, "cmd_2", leaseEpoch = 2, url = "http://169.254.169.254/latest/meta-data/")
        assertFalse(ssrf.ok)

        val valid = bridge.navigate(session.providerSessionId, "cmd_3", leaseEpoch = 2, url = "https://example.org/dashboard")
        assertTrue(valid.ok)
        assertEquals("https://example.org/dashboard", valid.url)

        val closed = bridge.shutdown()
        assertEquals(1, closed)
        assertFalse(bridge.heartbeat().online)
    }
}
