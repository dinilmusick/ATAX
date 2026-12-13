package com.atax.localworker.message

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color as AndroidColor
import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.ClickableText
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.atax.localworker.model.RemoteMessageContentFormats

/**
 * Renders ATAX remote messages in `plain_text`, `markdown`, or sanitized `html`.
 * All clickable links are validated via SafeUrlValidator (HTTPS only) and routed to the browser.
 */
@Composable
fun RichMessageBody(
    body: String,
    contentFormat: String,
    textColor: Color,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val normalizedFormat = RemoteMessageContentFormats.normalize(contentFormat)
    val openSafeUrl: (String) -> Unit = { rawUrl ->
        openValidatedHttpsUrl(context, rawUrl)
    }

    when (normalizedFormat) {
        RemoteMessageContentFormats.MARKDOWN -> {
            MarkdownMessageView(
                markdown = body,
                textColor = textColor,
                onOpenUrl = openSafeUrl,
                modifier = modifier,
            )
        }
        RemoteMessageContentFormats.HTML -> {
            SanitizedHtmlMessageView(
                rawHtml = body,
                darkTheme = isSystemInDarkTheme(),
                onOpenUrl = openSafeUrl,
                modifier = modifier,
            )
        }
        else -> {
            PlainTextMessageView(
                text = body,
                textColor = textColor,
                onOpenUrl = openSafeUrl,
                modifier = modifier,
            )
        }
    }
}

fun openValidatedHttpsUrl(context: Context, rawUrl: String): Boolean {
    val checked = SafeUrlValidator.validateHttpsUrl(rawUrl)
    if (!checked.valid || checked.normalizedUrl == null) return false
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(checked.normalizedUrl)).apply {
        addCategory(Intent.CATEGORY_BROWSABLE)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    return runCatching {
        context.startActivity(intent)
        true
    }.getOrDefault(false)
}

@Composable
private fun PlainTextMessageView(
    text: String,
    textColor: Color,
    onOpenUrl: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val linkColor = MaterialTheme.colorScheme.primary
    val codeBg = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f)
    val annotated = remember(text, linkColor) {
        buildSpanAnnotatedString(MarkdownParser.parseInline(text), linkColor, codeBg, plainLinksOnly = true)
    }
    LinkedText(
        text = annotated,
        style = MaterialTheme.typography.bodyMedium.copy(color = textColor),
        onOpenUrl = onOpenUrl,
        modifier = modifier,
    )
}

@Composable
private fun MarkdownMessageView(
    markdown: String,
    textColor: Color,
    onOpenUrl: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val blocks = remember(markdown) { MarkdownParser.parse(markdown) }
    val linkColor = MaterialTheme.colorScheme.primary
    val codeBg = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.65f)
    val quoteBorder = MaterialTheme.colorScheme.outline

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        for (block in blocks) {
            when (block) {
                is MarkdownBlock.Heading -> {
                    val style = when (block.level) {
                        1 -> MaterialTheme.typography.titleMedium
                        2 -> MaterialTheme.typography.titleSmall
                        else -> MaterialTheme.typography.labelLarge
                    }.copy(color = textColor, fontWeight = FontWeight.SemiBold)
                    LinkedText(
                        text = buildSpanAnnotatedString(block.spans, linkColor, codeBg),
                        style = style,
                        onOpenUrl = onOpenUrl,
                    )
                }
                is MarkdownBlock.Paragraph -> {
                    LinkedText(
                        text = buildSpanAnnotatedString(block.spans, linkColor, codeBg),
                        style = MaterialTheme.typography.bodyMedium.copy(color = textColor),
                        onOpenUrl = onOpenUrl,
                    )
                }
                is MarkdownBlock.Quote -> {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(codeBg.copy(alpha = 0.35f), RoundedCornerShape(6.dp))
                            .padding(horizontal = 8.dp, vertical = 6.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .padding(end = 8.dp)
                                .background(quoteBorder, RoundedCornerShape(2.dp))
                                .padding(horizontal = 1.5.dp, vertical = 10.dp),
                        )
                        LinkedText(
                            text = buildSpanAnnotatedString(block.spans, linkColor, codeBg),
                            style = MaterialTheme.typography.bodySmall.copy(
                                color = textColor.copy(alpha = 0.9f),
                                fontStyle = FontStyle.Italic,
                            ),
                            onOpenUrl = onOpenUrl,
                        )
                    }
                }
                is MarkdownBlock.CodeBlock -> {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(codeBg, RoundedCornerShape(6.dp))
                            .padding(8.dp),
                    ) {
                        Text(
                            text = block.code,
                            style = MaterialTheme.typography.bodySmall.copy(
                                fontFamily = FontFamily.Monospace,
                                color = textColor,
                            ),
                        )
                    }
                }
                is MarkdownBlock.BulletItem -> {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = block.marker,
                            style = MaterialTheme.typography.bodyMedium.copy(
                                color = textColor,
                                fontWeight = FontWeight.SemiBold,
                            ),
                        )
                        LinkedText(
                            text = buildSpanAnnotatedString(block.spans, linkColor, codeBg),
                            style = MaterialTheme.typography.bodyMedium.copy(color = textColor),
                            onOpenUrl = onOpenUrl,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun SanitizedHtmlMessageView(
    rawHtml: String,
    darkTheme: Boolean,
    onOpenUrl: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val safeDocument = remember(rawHtml, darkTheme) {
        HtmlSanitizer.wrapForSafeWebView(rawHtml, darkTheme)
    }

    AndroidView(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 36.dp, max = 360.dp),
        factory = { ctx ->
            WebView(ctx).apply {
                setBackgroundColor(AndroidColor.TRANSPARENT)
                settings.apply {
                    javaScriptEnabled = false
                    domStorageEnabled = false
                    allowFileAccess = false
                    allowContentAccess = false
                    @Suppress("DEPRECATION")
                    allowFileAccessFromFileURLs = false
                    @Suppress("DEPRECATION")
                    allowUniversalAccessFromFileURLs = false
                    mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    loadsImagesAutomatically = false
                    blockNetworkLoads = true
                    setSupportMultipleWindows(false)
                    builtInZoomControls = false
                }
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                        val url = request?.url?.toString().orEmpty()
                        if (url.isNotEmpty()) {
                            onOpenUrl(url)
                        }
                        return true
                    }
                }
            }
        },
        update = { webView ->
            webView.loadDataWithBaseURL(null, safeDocument, "text/html", "UTF-8", null)
        },
    )
}

@Suppress("DEPRECATION")
@Composable
private fun LinkedText(
    text: AnnotatedString,
    style: TextStyle,
    onOpenUrl: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    ClickableText(
        text = text,
        style = style,
        modifier = modifier,
        onClick = { offset ->
            text.getStringAnnotations(tag = URL_TAG, start = offset, end = offset)
                .firstOrNull()
                ?.let { annotation -> onOpenUrl(annotation.item) }
        },
    )
}

private fun buildSpanAnnotatedString(
    spans: List<InlineSpan>,
    linkColor: Color,
    codeBg: Color,
    plainLinksOnly: Boolean = false,
): AnnotatedString = buildAnnotatedString {
    for (span in spans) {
        when (span) {
            is InlineSpan.Text -> append(span.value)
            is InlineSpan.Bold -> {
                if (plainLinksOnly) append("**${span.value}**")
                else withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(span.value) }
            }
            is InlineSpan.Italic -> {
                if (plainLinksOnly) append("*${span.value}*")
                else withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(span.value) }
            }
            is InlineSpan.Code -> {
                if (plainLinksOnly) append("`${span.value}`")
                else withStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = codeBg)) { append(" ${span.value} ") }
            }
            is InlineSpan.Link -> {
                pushStringAnnotation(tag = URL_TAG, annotation = span.url)
                withStyle(SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline)) {
                    append(span.label)
                }
                pop()
            }
        }
    }
}

private const val URL_TAG = "ATAX_HTTPS_URL"
