package com.atax.localworker.worker

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.file.Files
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class JobRunnerTest {

    @Test
    fun extractArchiveSafely_stripsTopLevelDirAndRejectsZipSlip() {
        val tempRoot = Files.createTempDirectory("atax-zip-test").toFile()
        try {
            val dest = File(tempRoot, "repo").apply { mkdirs() }
            val zipBytes = buildZipBytes(
                "ATAX-main/" to null,
                "ATAX-main/README.md" to "hello atax",
                "ATAX-main/scripts/check.sh" to "echo ok",
            )
            JobRunner.extractArchiveSafely(ByteArrayInputStream(zipBytes), dest)

            assertTrue(File(dest, "README.md").exists())
            assertEquals("hello atax", File(dest, "README.md").readText())
            assertEquals("echo ok", File(dest, "scripts/check.sh").readText())
            assertFalse(File(dest, "ATAX-main").exists())

            val evilZip = buildZipBytes("../../pwned.txt" to "nope")
            val evilDest = File(tempRoot, "evil").apply { mkdirs() }
            assertThrows(IllegalArgumentException::class.java) {
                JobRunner.extractArchiveSafely(ByteArrayInputStream(evilZip), evilDest)
            }
            assertFalse(File(tempRoot, "pwned.txt").exists())
        } finally {
            tempRoot.deleteRecursively()
        }
    }

    private fun buildZipBytes(vararg entries: Pair<String, String?>): ByteArray {
        val baos = ByteArrayOutputStream()
        ZipOutputStream(baos).use { zos ->
            for ((name, content) in entries) {
                zos.putNextEntry(ZipEntry(name))
                if (content != null) {
                    zos.write(content.toByteArray(Charsets.UTF_8))
                }
                zos.closeEntry()
            }
        }
        return baos.toByteArray()
    }
}
