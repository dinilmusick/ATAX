package com.atax.localworker.message

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RichMessageSanitizerTest {

    @Test
    fun safeUrlValidator_allowsHttpsAndRejectsDangerousSchemes() {
        assertTrue(SafeUrlValidator.validateHttpsUrl("https://github.com/dinilmusick/ATAX/pull/1967").valid)
        assertTrue(SafeUrlValidator.validateHttpsUrl("https://example.com/path?q=1#top").valid)

        val badUrls = listOf(
            "javascript:alert(1)",
            "JAVASCRIPT:void(0)",
            "file:///etc/passwd",
            "content://com.android.contacts/data",
            "data:text/html,<script>alert(1)</script>",
            "intent://scan/#Intent;scheme=zxing;end",
            "http://insecure.example.com",
            "https://example.com/has space",
            "",
        )
        for (bad in badUrls) {
            assertFalse("Expected '$bad' to be rejected", SafeUrlValidator.validateHttpsUrl(bad).valid)
        }
    }

    @Test
    fun htmlSanitizer_stripsScriptsEventHandlersAndUnsafeLinks() {
        val hostile = """
            <h2>Status</h2>
            <script>alert('xss')</script>
            <iframe src="https://evil.example"></iframe>
            <p onclick="steal()">Click <a href="javascript:alert(1)">bad</a> and <a href="https://atax.dev" onmouseover="x()">good</a></p>
            <img src="x" onerror="alert(2)" />
        """.trimIndent()

        val clean = HtmlSanitizer.sanitizeFragment(hostile)
        assertFalse(clean.contains("<script", ignoreCase = true))
        assertFalse(clean.contains("alert(", ignoreCase = true))
        assertFalse(clean.contains("<iframe", ignoreCase = true))
        assertFalse(clean.contains("onclick", ignoreCase = true))
        assertFalse(clean.contains("onerror", ignoreCase = true))
        assertFalse(clean.contains("javascript:", ignoreCase = true))
        assertTrue(clean.contains("<h2>Status</h2>"))
        assertTrue(clean.contains("<a href=\"https://atax.dev\" rel=\"noopener noreferrer\">good</a>"))

        val wrapped = HtmlSanitizer.wrapForSafeWebView(hostile, darkTheme = true)
        assertTrue(wrapped.contains("Content-Security-Policy"))
        assertTrue(wrapped.contains("default-src 'none'"))
    }

    @Test
    fun markdownParser_parsesBlocksAndRejectsUnsafeLinks() {
        val md = """
            # Release Notes
            > Verified on SO-51C
            - **Bold** item with [safe](https://example.com) and [bad](javascript:alert(1))
            ```kotlin
            val ok = true
            ```
        """.trimIndent()

        val blocks = MarkdownParser.parse(md)
        assertEquals(4, blocks.size)
        assertTrue(blocks[0] is MarkdownBlock.Heading)
        assertTrue(blocks[1] is MarkdownBlock.Quote)
        val bullet = blocks[2] as MarkdownBlock.BulletItem
        assertTrue(bullet.spans.any { it is InlineSpan.Bold && it.value == "Bold" })
        assertTrue(bullet.spans.any { it is InlineSpan.Link && it.url == "https://example.com" })
        assertFalse(bullet.spans.any { it is InlineSpan.Link && it.url.startsWith("javascript:") })
        val code = blocks[3] as MarkdownBlock.CodeBlock
        assertEquals("kotlin", code.language)
        assertEquals("val ok = true", code.code)
    }
}
