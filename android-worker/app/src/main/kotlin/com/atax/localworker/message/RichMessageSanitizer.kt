package com.atax.localworker.message

import java.net.URI

/**
 * Pure-JVM URL validator for browser navigation (`open_url`) and rich-message links.
 * Strictly allows validated HTTPS URLs and rejects dangerous schemes.
 */
object SafeUrlValidator {
    private const val MAX_URL_LENGTH = 2048

    private val FORBIDDEN_SCHEMES = listOf(
        "javascript:",
        "file:",
        "content:",
        "data:",
        "intent:",
        "vbscript:",
        "blob:",
        "about:",
    )

    data class ValidationResult(
        val valid: Boolean,
        val normalizedUrl: String? = null,
        val error: String? = null,
    )

    fun validateHttpsUrl(rawUrl: String?): ValidationResult {
        val trimmed = rawUrl?.trim().orEmpty()
        if (trimmed.isEmpty() || trimmed.length > MAX_URL_LENGTH) {
            return ValidationResult(false, error = "URL must be a non-empty HTTPS URL (max $MAX_URL_LENGTH chars)")
        }
        if (trimmed.any { it.isISOControl() || it.isWhitespace() }) {
            return ValidationResult(false, error = "URL must not contain whitespace or control characters")
        }
        val lower = trimmed.lowercase()
        for (scheme in FORBIDDEN_SCHEMES) {
            if (lower.startsWith(scheme)) {
                return ValidationResult(false, error = "Rejected unsafe URL scheme \"$scheme\"")
            }
        }
        val uri = runCatching { URI(trimmed) }.getOrNull()
            ?: return ValidationResult(false, error = "Malformed URL")
        if (!uri.scheme.equals("https", ignoreCase = true)) {
            return ValidationResult(false, error = "Only HTTPS URLs are permitted (got \"${uri.scheme ?: "none"}\")")
        }
        val host = uri.host?.trim().orEmpty()
        if (host.isEmpty() || host.length > 253) {
            return ValidationResult(false, error = "HTTPS URL must include a valid host")
        }
        return ValidationResult(true, normalizedUrl = uri.toASCIIString())
    }
}

/**
 * Strict allowlist HTML sanitizer for remote messages with contentFormat == "html".
 *
 * - Strips dangerous container elements and their inner contents (<script>, <style>, <iframe>,
 *   <object>, <embed>, <svg>, <math>, <form>, <textarea>, <select>, <noscript>, <template>).
 * - Allows only safe structural/formatting elements.
 * - Strips all attributes except validated HTTPS `href` on `<a>` tags (rejecting javascript:,
 *   data:, file:, content:, intent:, and all `on*` event handlers).
 */
object HtmlSanitizer {
    private val STRIP_WITH_CONTENT_TAGS = setOf(
        "script",
        "style",
        "iframe",
        "frame",
        "frameset",
        "object",
        "embed",
        "applet",
        "svg",
        "math",
        "form",
        "input",
        "button",
        "select",
        "textarea",
        "meta",
        "link",
        "base",
        "head",
        "title",
        "noscript",
        "template",
        "audio",
        "video",
        "source",
    )

    private val ALLOWED_TAGS = setOf(
        "p", "br", "div", "span",
        "strong", "b", "em", "i", "u", "s", "del", "small", "sub", "sup",
        "code", "pre", "blockquote",
        "ul", "ol", "li",
        "h1", "h2", "h3", "h4", "h5", "h6",
        "a", "hr",
        "table", "thead", "tbody", "tr", "th", "td",
    )

    private val VOID_TAGS = setOf("br", "hr")

    private val COMMENT_REGEX = Regex("<!--[\\s\\S]*?-->")
    private val TAG_REGEX = Regex("<\\s*(/?)\\s*([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>")
    private val HREF_REGEX = Regex(
        """(?i)\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))""",
    )

    fun sanitizeFragment(rawHtml: String): String {
        if (rawHtml.isBlank()) return ""
        var working = COMMENT_REGEX.replace(rawHtml, "")

        // Remove dangerous elements along with their inner content.
        for (tag in STRIP_WITH_CONTENT_TAGS) {
            val paired = Regex("(?is)<\\s*$tag\\b[^>]*>[\\s\\S]*?<\\s*/\\s*$tag\\s*>")
            working = paired.replace(working, "")
            val unclosed = Regex("(?is)<\\s*/?\\s*$tag\\b[^>]*>")
            working = unclosed.replace(working, "")
        }

        val out = StringBuilder(working.length)
        var lastIndex = 0
        for (match in TAG_REGEX.findAll(working)) {
            if (match.range.first > lastIndex) {
                out.append(escapeTextSegment(working.substring(lastIndex, match.range.first)))
            }
            val isClosing = match.groupValues[1] == "/"
            val tagName = match.groupValues[2].lowercase()
            val rawAttrs = match.groupValues[3]

            if (tagName in ALLOWED_TAGS) {
                if (isClosing) {
                    if (tagName !in VOID_TAGS) {
                        out.append("</").append(tagName).append(">")
                    }
                } else if (tagName == "a") {
                    val hrefMatch = HREF_REGEX.find(rawAttrs)
                    val rawHref = hrefMatch?.let {
                        it.groupValues[1].ifEmpty { it.groupValues[2].ifEmpty { it.groupValues[3] } }
                    }?.let(::unescapeBasicEntities)
                    val checked = SafeUrlValidator.validateHttpsUrl(rawHref)
                    if (checked.valid && checked.normalizedUrl != null) {
                        out.append("<a href=\"")
                            .append(escapeAttr(checked.normalizedUrl))
                            .append("\" rel=\"noopener noreferrer\">")
                    } else {
                        out.append("<span>")
                    }
                } else if (tagName in VOID_TAGS) {
                    out.append("<").append(tagName).append(" />")
                } else {
                    out.append("<").append(tagName).append(">")
                }
            }
            lastIndex = match.range.last + 1
        }
        if (lastIndex < working.length) {
            out.append(escapeTextSegment(working.substring(lastIndex)))
        }
        return out.toString().trim()
    }

    fun wrapForSafeWebView(rawHtml: String, darkTheme: Boolean): String {
        val clean = sanitizeFragment(rawHtml)
        val fg = if (darkTheme) "#E2E8F0" else "#0F172A"
        val bg = "transparent"
        val link = if (darkTheme) "#93C5FD" else "#1D4ED8"
        val codeBg = if (darkTheme) "rgba(148,163,184,0.18)" else "rgba(15,23,42,0.08)"
        val border = if (darkTheme) "rgba(148,163,184,0.35)" else "rgba(15,23,42,0.2)"
        return """<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />
<style>
  body { margin: 0; padding: 2px 0; color: $fg; background: $bg; font-family: sans-serif; font-size: 14px; line-height: 1.45; word-wrap: break-word; }
  h1, h2, h3, h4 { margin: 6px 0 4px; font-weight: 600; }
  h1 { font-size: 18px; } h2 { font-size: 16px; } h3 { font-size: 15px; }
  p { margin: 0 0 8px; } p:last-child { margin-bottom: 0; }
  a { color: $link; text-decoration: underline; }
  code { font-family: monospace; background: $codeBg; padding: 1px 4px; border-radius: 4px; font-size: 13px; }
  pre { background: $codeBg; padding: 8px; border-radius: 6px; overflow-x: auto; margin: 6px 0; }
  pre code { background: transparent; padding: 0; }
  blockquote { margin: 6px 0; padding-left: 10px; border-left: 3px solid $border; opacity: 0.9; }
  ul, ol { margin: 4px 0 8px 18px; padding: 0; }
  table { border-collapse: collapse; width: 100%; margin: 6px 0; font-size: 13px; }
  th, td { border: 1px solid $border; padding: 4px 6px; text-align: left; }
</style>
</head>
<body>$clean</body>
</html>"""
    }

    private fun escapeTextSegment(text: String): String =
        text.replace("<", "&lt;").replace(">", "&gt;")

    private fun escapeAttr(value: String): String = value
        .replace("&", "&amp;")
        .replace("\"", "&quot;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")

    private fun unescapeBasicEntities(value: String): String = value
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
}

sealed class MarkdownBlock {
    data class Heading(val level: Int, val spans: List<InlineSpan>) : MarkdownBlock()
    data class Paragraph(val spans: List<InlineSpan>) : MarkdownBlock()
    data class Quote(val spans: List<InlineSpan>) : MarkdownBlock()
    data class CodeBlock(val language: String?, val code: String) : MarkdownBlock()
    data class BulletItem(val marker: String, val spans: List<InlineSpan>) : MarkdownBlock()
}

sealed class InlineSpan {
    data class Text(val value: String) : InlineSpan()
    data class Bold(val value: String) : InlineSpan()
    data class Italic(val value: String) : InlineSpan()
    data class Code(val value: String) : InlineSpan()
    data class Link(val label: String, val url: String) : InlineSpan()
}

/**
 * Lightweight, safe, zero-dependency Markdown parser for Android remote messages.
 * Supports headings, paragraphs, bold, italic, inline code, fenced code blocks,
 * blockquotes, bullet/numbered lists, and validated HTTPS links.
 */
object MarkdownParser {
    private val HEADING_REGEX = Regex("^(#{1,3})\\s+(.+)$")
    private val ORDERED_LIST_REGEX = Regex("^(\\d+\\.)\\s+(.+)$")
    private val UNORDERED_LIST_REGEX = Regex("^[-*+]\\s+(.+)$")
    private val INLINE_TOKEN_REGEX = Regex(
        """(\[([^\]]+)]\(([^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|https://[^\s<>()]+)"""
    )

    fun parse(markdown: String): List<MarkdownBlock> {
        val lines = markdown.replace("\r\n", "\n").split("\n")
        val blocks = mutableListOf<MarkdownBlock>()
        var i = 0
        while (i < lines.size) {
            val rawLine = lines[i]
            val trimmed = rawLine.trim()
            if (trimmed.isEmpty()) {
                i += 1
                continue
            }
            if (trimmed.startsWith("```")) {
                val lang = trimmed.removePrefix("```").trim().takeIf { it.isNotEmpty() }
                val codeLines = mutableListOf<String>()
                i += 1
                while (i < lines.size && !lines[i].trim().startsWith("```")) {
                    codeLines.add(lines[i])
                    i += 1
                }
                if (i < lines.size) i += 1
                blocks.add(MarkdownBlock.CodeBlock(lang, codeLines.joinToString("\n")))
                continue
            }
            val heading = HEADING_REGEX.matchEntire(trimmed)
            if (heading != null) {
                blocks.add(MarkdownBlock.Heading(heading.groupValues[1].length, parseInline(heading.groupValues[2])))
                i += 1
                continue
            }
            if (trimmed.startsWith(">")) {
                val quoteLines = mutableListOf<String>()
                while (i < lines.size && lines[i].trim().startsWith(">")) {
                    quoteLines.add(lines[i].trim().removePrefix(">").trim())
                    i += 1
                }
                blocks.add(MarkdownBlock.Quote(parseInline(quoteLines.joinToString("\n"))))
                continue
            }
            val unordered = UNORDERED_LIST_REGEX.matchEntire(trimmed)
            if (unordered != null) {
                blocks.add(MarkdownBlock.BulletItem("•", parseInline(unordered.groupValues[1])))
                i += 1
                continue
            }
            val ordered = ORDERED_LIST_REGEX.matchEntire(trimmed)
            if (ordered != null) {
                blocks.add(MarkdownBlock.BulletItem(ordered.groupValues[1], parseInline(ordered.groupValues[2])))
                i += 1
                continue
            }
            val paragraphLines = mutableListOf<String>()
            while (
                i < lines.size &&
                lines[i].trim().isNotEmpty() &&
                !lines[i].trim().startsWith("```") &&
                !lines[i].trim().startsWith(">") &&
                HEADING_REGEX.matchEntire(lines[i].trim()) == null &&
                UNORDERED_LIST_REGEX.matchEntire(lines[i].trim()) == null &&
                ORDERED_LIST_REGEX.matchEntire(lines[i].trim()) == null
            ) {
                paragraphLines.add(lines[i].trimEnd())
                i += 1
            }
            blocks.add(MarkdownBlock.Paragraph(parseInline(paragraphLines.joinToString("\n"))))
        }
        return blocks
    }

    fun parseInline(text: String): List<InlineSpan> {
        val spans = mutableListOf<InlineSpan>()
        var cursor = 0
        for (match in INLINE_TOKEN_REGEX.findAll(text)) {
            if (match.range.first > cursor) {
                spans.add(InlineSpan.Text(text.substring(cursor, match.range.first)))
            }
            val full = match.groupValues[0]
            val linkLabel = match.groupValues[2]
            val linkUrl = match.groupValues[3]
            val code = match.groupValues[4]
            val bold = match.groupValues[5]
            val italic = match.groupValues[6]

            when {
                linkLabel.isNotEmpty() && linkUrl.isNotEmpty() -> {
                    val checked = SafeUrlValidator.validateHttpsUrl(linkUrl)
                    if (checked.valid && checked.normalizedUrl != null) {
                        spans.add(InlineSpan.Link(linkLabel, checked.normalizedUrl))
                    } else {
                        spans.add(InlineSpan.Text(linkLabel))
                    }
                }
                code.isNotEmpty() -> spans.add(InlineSpan.Code(code))
                bold.isNotEmpty() -> spans.add(InlineSpan.Bold(bold))
                italic.isNotEmpty() -> spans.add(InlineSpan.Italic(italic))
                full.startsWith("https://") -> {
                    val cleaned = full.trimEnd('.', ',', ';', '!', '?')
                    val trailing = full.removePrefix(cleaned)
                    val checked = SafeUrlValidator.validateHttpsUrl(cleaned)
                    if (checked.valid && checked.normalizedUrl != null) {
                        spans.add(InlineSpan.Link(cleaned, checked.normalizedUrl))
                        if (trailing.isNotEmpty()) spans.add(InlineSpan.Text(trailing))
                    } else {
                        spans.add(InlineSpan.Text(full))
                    }
                }
                else -> spans.add(InlineSpan.Text(full))
            }
            cursor = match.range.last + 1
        }
        if (cursor < text.length) {
            spans.add(InlineSpan.Text(text.substring(cursor)))
        }
        return spans
    }
}
