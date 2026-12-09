package com.atax.localworker.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.File
import java.nio.file.Files

class WorkerModelsTest {

    @Test
    fun sanitizeWorkerId_normalizesInvalidCharsAndBounds() {
        assertEquals("Pixel-8-android-arm64-v8a", sanitizeWorkerId("Pixel 8/android (arm64-v8a)!"))
        assertEquals("android-worker", sanitizeWorkerId("a"))
        assertEquals("android-worker", sanitizeWorkerId("   "))
        val oversized = "x".repeat(120)
        assertEquals(80, sanitizeWorkerId(oversized).length)
    }

    @Test
    fun parseFleetUrls_filtersInvalidSchemesAndDeduplicates() {
        val parsed = parseFleetUrls(
            """
            https://atax.dextro1n1laevo.workers.dev/
            http://insecure.example.com
            https://atax.todadjp.workers.dev, https://atax.dextro1n1laevo.workers.dev
            http://10.0.2.2:8787/
            """.trimIndent(),
        )
        assertEquals(
            listOf(
                "https://atax.dextro1n1laevo.workers.dev",
                "https://atax.todadjp.workers.dev",
                "http://10.0.2.2:8787",
            ),
            parsed,
        )
    }

    @Test
    fun resolveSafeRepoDir_blocksPathTraversalAndAllowsValidNames() {
        val root = Files.createTempDirectory("atax-ws-test").toFile()
        try {
            val valid = resolveSafeRepoDir(root, "ATAX_main-1.0")
            assertEquals(File(root.canonicalFile, "ATAX_main-1.0"), valid)

            assertThrows(IllegalArgumentException::class.java) {
                resolveSafeRepoDir(root, "../escape")
            }
            assertThrows(IllegalArgumentException::class.java) {
                resolveSafeRepoDir(root, "nested/dir")
            }
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun buildGitHubArchiveUrl_parsesHttpsRepoUrlsAndRejectsUnsafeRefs() {
        assertEquals(
            "https://github.com/dinilmusick/ATAX/archive/main.zip",
            buildGitHubArchiveUrl("https://github.com/dinilmusick/ATAX.git", "main"),
        )
        assertEquals(
            "https://github.com/dinilmusick/ATAX/archive/feature/realtime.zip",
            buildGitHubArchiveUrl("https://github.com/dinilmusick/ATAX", "feature/realtime"),
        )
        assertNull(buildGitHubArchiveUrl("https://gitlab.com/org/repo.git", "main"))
        assertNull(buildGitHubArchiveUrl("https://github.com/dinilmusick/ATAX", "../bad"))
    }

    @Test
    fun buildPairBrowserUrl_appendsSafeDeepLinkRedirect() {
        assertEquals(
            "https://atax.dextro1n1laevo.workers.dev/worker/pair?code=ABCD-EFGH&app_redirect=ataxworker%3A%2F%2Fpaired",
            buildPairBrowserUrl("https://atax.dextro1n1laevo.workers.dev/worker/pair?code=ABCD-EFGH"),
        )
    }
}
