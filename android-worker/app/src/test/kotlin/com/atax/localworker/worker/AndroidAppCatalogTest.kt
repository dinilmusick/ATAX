package com.atax.localworker.worker

import com.atax.localworker.model.AndroidInstalledAppDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidAppCatalogTest {

    private val sampleApps = listOf(
        AndroidInstalledAppDto("com.z.app", "Zebra", "1.0", 1, true, false),
        AndroidInstalledAppDto("com.a.browser", "Alpha Browser", "2.1", 21, true, false),
        AndroidInstalledAppDto("com.a.browser", "Alpha Browser Duplicate", "2.1", 21, true, false),
        AndroidInstalledAppDto("com.android.settings", "Settings", "14", 34, true, true),
        AndroidInstalledAppDto("com.b.notes", "beta notes", "3.0", 30, true, false),
    )

    @Test
    fun filterAndPaginate_deduplicatesAndSortsDeterministically() {
        val page1 = AndroidAppCatalog.filterAndPaginate(
            apps = sampleApps,
            workerId = "SO-51C-android-arm64-v8a",
            offset = 0,
            limit = 2,
        )
        assertEquals(4, page1.totalCount)
        assertTrue(page1.hasMore)
        assertEquals(listOf("com.a.browser", "com.b.notes"), page1.apps.map { it.packageName })

        val page2 = AndroidAppCatalog.filterAndPaginate(
            apps = sampleApps,
            workerId = "SO-51C-android-arm64-v8a",
            offset = 2,
            limit = 2,
        )
        assertFalse(page2.hasMore)
        assertEquals(listOf("com.android.settings", "com.z.app"), page2.apps.map { it.packageName })
    }

    @Test
    fun filterAndPaginate_filtersByQueryAndExcludesSystemApps() {
        val filtered = AndroidAppCatalog.filterAndPaginate(
            apps = sampleApps,
            workerId = "SO-51C-android-arm64-v8a",
            query = "browser",
            includeSystem = false,
        )
        assertEquals(1, filtered.totalCount)
        assertEquals("com.a.browser", filtered.apps.single().packageName)

        val nonSystem = AndroidAppCatalog.filterAndPaginate(
            apps = sampleApps,
            workerId = "SO-51C-android-arm64-v8a",
            includeSystem = false,
        )
        assertEquals(3, nonSystem.totalCount)
        assertFalse(nonSystem.apps.any { it.packageName == "com.android.settings" })
    }
}
