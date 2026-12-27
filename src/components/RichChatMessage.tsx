import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  Box,
  Brain,
  Check,
  CheckSquare,
  ClipboardList,
  Copy,
  Eye,
  LayoutGrid,
  Loader2,
  Play,
  Sparkles,
  Square,
  Target,
  Users,
} from 'lucide-react';
import type { BoardOpsPayload } from '../types/agoraBoard';
import { parseBoardOpsFromText } from '../utils/agoraBoard';

export interface MentionedEntityRef {
  id: string;
  kind: 'agent' | 'atax' | 'brain' | 'vision' | 'goal' | 'storage_volume' | 'capability_workflow' | 'board_element' | string;
  subkind?: string | null;
  handle: string;
  title: string;
  status?: string | null;
  nodeKey?: string | null;
  description?: string;
  tags?: string[];
  boardId?: string;
  elementId?: string;
}

export interface ChatPollVote {
  voterId: string;
  voterLabel?: string;
  votedAt?: string;
}

export interface ChatPollOption {
  id: string;
  label: string;
  votes?: Array<ChatPollVote | string>;
}

export interface ChatPoll {
  id: string;
  question: string;
  allowMultiple?: boolean;
  options: ChatPollOption[];
}

export interface ChatQuestionnaireQuestion {
  id: string;
  prompt: string;
  type: 'single_choice' | 'multi_choice' | 'text' | 'rating' | 'boolean';
  required?: boolean;
  options?: string[];
  scaleMin?: number;
  scaleMax?: number;
  placeholder?: string;
}

export interface ChatQuestionnaireSubmission {
  respondentId: string;
  respondentLabel?: string;
  submittedAt?: string;
  answers: Record<string, string | string[] | number | boolean>;
}

export interface ChatQuestionnaire {
  id: string;
  title: string;
  description?: string;
  status?: 'open' | 'closed';
  questions: ChatQuestionnaireQuestion[];
  submissions?: ChatQuestionnaireSubmission[];
}

export interface RichChatMessageProps {
  messageId: string;
  body: string;
  contentFormat?: 'plain_text' | 'markdown' | 'html' | string;
  polls?: ChatPoll[];
  questionnaires?: ChatQuestionnaire[];
  mentionedEntities?: MentionedEntityRef[];
  currentVoterId: string;
  votingPollKey?: string | null;
  submittingQuestionnaireKey?: string | null;
  onVotePoll?: (messageId: string, pollId: string, optionId: string) => void;
  onSubmitQuestionnaire?: (
    messageId: string,
    questionnaireId: string,
    answers: Record<string, string | string[] | number | boolean>
  ) => void;
  onSelectEntityMention?: (entity: MentionedEntityRef) => void;
  onFocusBoardElement?: (elementId: string, boardId?: string) => void;
  onApplyBoardOps?: (payload: BoardOpsPayload) => void;
  boardOpsApplied?: boolean;
  compact?: boolean;
  isOwnBubble?: boolean;
}

const ALLOWED_HTML_TAGS = new Set([
  'div', 'span', 'p', 'br', 'hr',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'strong', 'b', 'em', 'i', 'u', 's', 'del', 'mark', 'small', 'sub', 'sup', 'kbd', 'abbr', 'cite', 'time',
  'code', 'pre', 'blockquote',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
  'a', 'img', 'figure', 'figcaption', 'details', 'summary', 'section', 'article', 'header', 'footer',
  'main', 'aside', 'nav', 'progress', 'meter', 'fieldset', 'legend', 'label',
]);

const ALLOWED_HTML_ATTRS = new Set([
  'href', 'src', 'alt', 'title', 'colspan', 'rowspan', 'open', 'align', 'style', 'width', 'height',
  'value', 'max', 'min', 'datetime',
]);

const ALLOWED_CSS_PROPS = new Set([
  'color', 'background', 'background-color', 'border', 'border-top', 'border-right', 'border-bottom', 'border-left',
  'border-color', 'border-radius', 'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'font-size', 'font-weight', 'font-style', 'font-family', 'text-align', 'text-decoration', 'line-height',
  'letter-spacing', 'text-transform', 'display', 'flex-direction', 'flex-wrap', 'align-items', 'justify-content',
  'gap', 'grid-template-columns', 'width', 'max-width', 'min-width', 'opacity', 'vertical-align', 'white-space',
]);

function isSafeHref(url: string): boolean {
  const trimmed = url.trim().toLowerCase();
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('mailto:')
  );
}

function isSafeImageSrc(url: string): boolean {
  const trimmed = url.trim().toLowerCase();
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    /^data:image\/(png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=]+$/i.test(url.trim())
  );
}

function sanitizeCssStyle(rawStyle: string): string {
  const out: string[] = [];
  for (const decl of String(rawStyle || '').split(';')) {
    const colonIdx = decl.indexOf(':');
    if (colonIdx <= 0) continue;
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    const val = decl.slice(colonIdx + 1).trim();
    if (!ALLOWED_CSS_PROPS.has(prop) || !val) continue;
    const lowerVal = val.toLowerCase();
    if (
      lowerVal.includes('url(') ||
      lowerVal.includes('expression(') ||
      lowerVal.includes('javascript:') ||
      lowerVal.includes('@import') ||
      lowerVal.includes('behavior:')
    ) {
      continue;
    }
    out.push(`${prop}: ${val.replace(/"/g, "'")}`);
  }
  return out.join('; ');
}

export function looksLikeHtmlFragment(rawText: string): boolean {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return false;
  if (/^<!doctype\s+html\b/i.test(trimmed) || /^<html\b/i.test(trimmed)) return true;
  if (
    /^<(?:div|section|article|table|header|footer|main|aside|nav|ul|ol|dl|h[1-6]|p|blockquote|figure|details|fieldset|pre|hr)\b[^>]*>/i.test(
      trimmed
    ) &&
    /<\/[a-z][a-z0-9-]*>\s*$/i.test(trimmed)
  ) {
    return true;
  }
  return false;
}

export function sanitizeHtmlFragment(rawHtml: string): string {
  if (!rawHtml || typeof window === 'undefined' || typeof DOMParser === 'undefined') {
    return rawHtml
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div>${rawHtml}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return '';

  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return (node.textContent || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (
      tag === 'script' ||
      tag === 'style' ||
      tag === 'iframe' ||
      tag === 'object' ||
      tag === 'embed' ||
      tag === 'form' ||
      tag === 'input' ||
      tag === 'button' ||
      tag === 'textarea' ||
      tag === 'select'
    ) {
      return '';
    }
    const childrenHtml = Array.from(el.childNodes).map(walk).join('');
    if (!ALLOWED_HTML_TAGS.has(tag)) {
      return childrenHtml;
    }
    const attrs: string[] = [];
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (!ALLOWED_HTML_ATTRS.has(name)) continue;
      if (name === 'href') {
        if (!isSafeHref(attr.value)) continue;
        attrs.push(`href="${attr.value.replace(/"/g, '&quot;')}"`);
        attrs.push('target="_blank"');
        attrs.push('rel="noopener noreferrer nofollow"');
      } else if (name === 'src') {
        if (tag !== 'img' || !isSafeImageSrc(attr.value)) continue;
        attrs.push(`src="${attr.value.replace(/"/g, '&quot;')}"`);
        attrs.push('loading="lazy"');
      } else if (name === 'style') {
        const cleanStyle = sanitizeCssStyle(attr.value);
        if (cleanStyle) attrs.push(`style="${cleanStyle.replace(/"/g, '&quot;')}"`);
      } else {
        attrs.push(`${name}="${attr.value.replace(/"/g, '&quot;')}"`);
      }
    }
    const attrStr = attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
    if (tag === 'br' || tag === 'hr' || tag === 'img') {
      return `<${tag}${attrStr} />`;
    }
    return `<${tag}${attrStr}>${childrenHtml}</${tag}>`;
  };

  return Array.from(root.childNodes).map(walk).join('');
}

function renderInlineMarkdown(text: string, keyPrefix: string, isOwnBubble: boolean): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRegex =
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|!\[[^\]]*\]\((https?:\/\/[^\s)]+)\)|\[[^\]]+\]\((https?:\/\/[^\s)]+)\)|<(?:b|strong|i|em|u|s|del|mark|small|sub|sup|kbd|span|a)\b[^>]*>[^<\n]*<\/(?:b|strong|i|em|u|s|del|mark|small|sub|sup|kbd|span|a)>|<br\s*\/?>|(^|\s)[@#][A-Za-z0-9._:/-]{2,96})/gi;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;

    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key}
          className={`px-1.5 py-0.5 rounded text-[11.5px] font-mono ${
            isOwnBubble
              ? 'bg-slate-900/20 text-slate-950'
              : 'bg-slate-950/70 text-cyan-200 border border-slate-700/60'
          }`}
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key} className="font-semibold">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      nodes.push(
        <del key={key} className="opacity-75">
          {token.slice(2, -2)}
        </del>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key} className="italic">
          {token.slice(1, -1)}
        </em>
      );
    } else if (token.startsWith('![')) {
      const imgMatch = /^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);
      if (imgMatch && isSafeImageSrc(imgMatch[2])) {
        nodes.push(
          <img
            key={key}
            src={imgMatch[2]}
            alt={imgMatch[1] || 'image'}
            loading="lazy"
            className="my-1.5 max-h-64 rounded-lg border border-slate-700/50 object-contain"
          />
        );
      } else {
        nodes.push(token);
      }
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);
      if (linkMatch) {
        nodes.push(
          <a
            key={key}
            href={linkMatch[2]}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className={`underline underline-offset-2 ${
              isOwnBubble ? 'text-slate-950 hover:text-slate-800' : 'text-cyan-300 hover:text-cyan-200'
            }`}
          >
            {linkMatch[1]}
          </a>
        );
      } else {
        nodes.push(token);
      }
    } else if (token.startsWith('<')) {
      const safeInline = sanitizeHtmlFragment(token);
      nodes.push(
        <span
          key={key}
          className="atax-inline-html"
          dangerouslySetInnerHTML={{ __html: safeInline }}
        />
      );
    } else if (token.includes('@') || token.includes('#')) {
      const leadSpace = token.startsWith(' ') ? ' ' : '';
      const mention = token.trim();
      const lower = mention.toLowerCase();
      if (leadSpace) nodes.push(leadSpace);
      let badgeCls = isOwnBubble
        ? 'bg-slate-950/20 text-slate-950'
        : 'bg-indigo-500/20 text-indigo-200 border border-indigo-400/30';
      if (!isOwnBubble) {
        if (lower.startsWith('@brain:') || lower.startsWith('#brain:')) {
          badgeCls = 'bg-violet-500/20 text-violet-200 border border-violet-400/35';
        } else if (lower.startsWith('#vision:') || lower.startsWith('@vision:')) {
          badgeCls = 'bg-amber-500/20 text-amber-200 border border-amber-400/35';
        } else if (lower.startsWith('#goal:') || lower.startsWith('@goal:')) {
          badgeCls = 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/35';
        } else if (lower.startsWith('#task:') || lower.startsWith('@task:')) {
          badgeCls = 'bg-sky-500/20 text-sky-200 border border-sky-400/35';
        }
      }
      nodes.push(
        <span
          key={key}
          className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md font-mono text-[11px] font-semibold ${badgeCls}`}
        >
          {mention}
        </span>
      );
    } else {
      nodes.push(token);
    }
    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

const HTML_RENDER_CLASSES =
  'atax-rich-html prose-sm max-w-none break-words [&_h1]:text-base [&_h1]:font-bold [&_h1]:my-1.5 [&_h2]:text-sm [&_h2]:font-bold [&_h2]:my-1.5 [&_h3]:text-[13px] [&_h3]:font-semibold [&_h3]:my-1 [&_table]:w-full [&_table]:border-collapse [&_table]:my-2 [&_th]:border [&_th]:border-slate-700/50 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_td]:border [&_td]:border-slate-700/40 [&_td]:px-2 [&_td]:py-1 [&_a]:underline [&_a]:text-cyan-300 [&_ul]:list-disc [&_ul]:pl-4 [&_ol]:list-decimal [&_ol]:pl-4 [&_hr]:my-2 [&_hr]:border-slate-700/60 [&_blockquote]:border-l-2 [&_blockquote]:border-cyan-400/50 [&_blockquote]:pl-3 [&_blockquote]:italic [&_img]:max-h-64 [&_img]:rounded-lg';

function CodeBlock({
  lang,
  code,
  isOwnBubble,
}: {
  lang: string;
  code: string;
  isOwnBubble: boolean;
}) {
  const [copied, setCopied] = useState(false);

  if (lang.toLowerCase() === 'html') {
    const safeHtml = sanitizeHtmlFragment(code);
    return (
      <div
        className={`my-2 rounded-xl border p-3 text-xs leading-relaxed ${HTML_RENDER_CLASSES} ${
          isOwnBubble
            ? 'bg-white/85 text-slate-900 border-slate-900/15'
            : 'bg-slate-950/80 text-slate-100 border-cyan-500/25'
        }`}
        dangerouslySetInnerHTML={{ __html: safeHtml }}
      />
    );
  }

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="my-2 rounded-xl overflow-hidden border border-slate-700/70 bg-slate-950/90 text-slate-100">
      <div className="flex items-center justify-between px-3 py-1.5 bg-slate-900/90 border-b border-slate-800 text-[10px] text-slate-400">
        <span className="font-mono uppercase tracking-wider">{lang || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 hover:text-cyan-300 transition cursor-pointer"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="p-3 overflow-x-auto text-[11.5px] leading-relaxed font-mono">
        <code>{code}</code>
      </pre>
    </div>
  );
}

const RAW_HTML_BLOCK_START =
  /^<(?:div|section|article|table|header|footer|main|aside|nav|ul|ol|dl|h[1-6]|p|blockquote|figure|details|fieldset|pre|hr)\b/i;

function renderMarkdownBlocks(markdown: string, isOwnBubble: boolean): React.ReactNode[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    const fenceMatch = /^```([A-Za-z0-9_-]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <CodeBlock key={`code-${i}`} lang={lang} code={codeLines.join('\n')} isOwnBubble={isOwnBubble} />
      );
      continue;
    }

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (RAW_HTML_BLOCK_START.test(trimmed)) {
      const htmlLines: string[] = [];
      while (i < lines.length && lines[i].trim() !== '') {
        htmlLines.push(lines[i]);
        i += 1;
      }
      const safeHtml = sanitizeHtmlFragment(htmlLines.join('\n'));
      blocks.push(
        <div
          key={`html-${i}`}
          className={`my-1.5 ${HTML_RENDER_CLASSES} ${
            isOwnBubble ? 'text-slate-950' : 'text-slate-100'
          }`}
          dangerouslySetInnerHTML={{ __html: safeHtml }}
        />
      );
      continue;
    }

    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
      blocks.push(
        <hr
          key={`hr-${i}`}
          className={`my-2 border-t ${isOwnBubble ? 'border-slate-900/25' : 'border-slate-700/70'}`}
        />
      );
      i += 1;
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = renderInlineMarkdown(headingMatch[2], `h-${i}`, isOwnBubble);
      const cls =
        level === 1
          ? 'text-base font-bold mt-2 mb-1'
          : level === 2
            ? 'text-sm font-bold mt-2 mb-1'
            : 'text-[13px] font-semibold mt-1.5 mb-0.5';
      blocks.push(
        <div key={`h-${i}`} className={cls}>
          {content}
        </div>
      );
      i += 1;
      continue;
    }

    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const splitRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      blocks.push(
        <div key={`tbl-${i}`} className="my-2 overflow-x-auto rounded-lg border border-slate-700/60">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className={isOwnBubble ? 'bg-slate-900/15' : 'bg-slate-950/70'}>
                {headers.map((h, hIdx) => (
                  <th key={hIdx} className="px-2.5 py-1.5 font-semibold border-b border-slate-700/50">
                    {renderInlineMarkdown(h, `th-${i}-${hIdx}`, isOwnBubble)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx} className="border-b border-slate-700/30 last:border-b-0">
                  {headers.map((_, cIdx) => (
                    <td key={cIdx} className="px-2.5 py-1.5 align-top">
                      {renderInlineMarkdown(row[cIdx] || '', `td-${i}-${rIdx}-${cIdx}`, isOwnBubble)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={`bq-${i}`}
          className={`my-1.5 pl-3 border-l-2 italic text-xs ${
            isOwnBubble ? 'border-slate-900/40 text-slate-900/90' : 'border-cyan-400/50 text-slate-300'
          }`}
        >
          {quoteLines.map((ql, qIdx) => (
            <div key={qIdx}>{renderInlineMarkdown(ql, `bq-${i}-${qIdx}`, isOwnBubble)}</div>
          ))}
        </blockquote>
      );
      continue;
    }

    if (/^\s*[-*]\s+\[([ xX])\]\s+/.test(line)) {
      const items: Array<{ checked: boolean; text: string }> = [];
      while (i < lines.length && /^\s*[-*]\s+\[([ xX])\]\s+/.test(lines[i])) {
        const m = /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/.exec(lines[i]);
        if (m) items.push({ checked: m[1].toLowerCase() === 'x', text: m[2] });
        i += 1;
      }
      blocks.push(
        <ul key={`chk-${i}`} className="my-1.5 space-y-1">
          {items.map((item, idx) => (
            <li key={idx} className="flex items-start gap-1.5">
              {item.checked ? (
                <CheckSquare className="w-3.5 h-3.5 mt-0.5 text-emerald-400 shrink-0" />
              ) : (
                <Square className="w-3.5 h-3.5 mt-0.5 opacity-60 shrink-0" />
              )}
              <span className={item.checked ? 'line-through opacity-75' : ''}>
                {renderInlineMarkdown(item.text, `chk-${i}-${idx}`, isOwnBubble)}
              </span>
            </li>
          ))}
        </ul>
      );
      continue;
    }

    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i]) && !/^\s*[-*]\s+\[[ xX]\]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="my-1.5 pl-4 list-disc space-y-1">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item, `ul-${i}-${idx}`, isOwnBubble)}</li>
          ))}
        </ul>
      );
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${i}`} className="my-1.5 pl-4 list-decimal space-y-1">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item, `ol-${i}-${idx}`, isOwnBubble)}</li>
          ))}
        </ol>
      );
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i].trim()) &&
      !RAW_HTML_BLOCK_START.test(lines[i].trim()) &&
      !/^(?:[-*_]\s*){3,}$/.test(lines[i].trim()) &&
      !/^(#{1,6})\s+/.test(lines[i].trim()) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !lines[i].trim().startsWith('>')
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push(
      <p key={`p-${i}`} className="my-1 first:mt-0 last:mb-0 whitespace-pre-wrap break-words">
        {paraLines.map((pl, pIdx) => (
          <React.Fragment key={pIdx}>
            {pIdx > 0 && <br />}
            {renderInlineMarkdown(pl, `p-${i}-${pIdx}`, isOwnBubble)}
          </React.Fragment>
        ))}
      </p>
    );
  }

  return blocks;
}

const QuestionnaireCard: React.FC<{
  messageId: string;
  questionnaire: ChatQuestionnaire;
  currentVoterId: string;
  isBusy: boolean;
  isOwnBubble: boolean;
  onSubmit?: (
    messageId: string,
    questionnaireId: string,
    answers: Record<string, string | string[] | number | boolean>
  ) => void;
}> = ({ messageId, questionnaire, currentVoterId, isBusy, isOwnBubble, onSubmit }) => {
  const submissions = Array.isArray(questionnaire.submissions) ? questionnaire.submissions : [];
  const existingMine = useMemo(
    () => submissions.find((s) => s.respondentId === currentVoterId) || null,
    [submissions, currentVoterId]
  );

  const [tab, setTab] = useState<'form' | 'results'>(existingMine ? 'results' : 'form');
  const [answers, setAnswers] = useState<Record<string, string | string[] | number | boolean>>(
    () => (existingMine?.answers ? { ...existingMine.answers } : {})
  );
  const [localError, setLocalError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSubmit || isBusy) return;
    for (const q of questionnaire.questions) {
      if (!q.required) continue;
      const val = answers[q.id];
      const missing =
        val === undefined ||
        val === null ||
        val === '' ||
        (Array.isArray(val) && val.length === 0);
      if (missing) {
        setLocalError(`Please answer: "${q.prompt}"`);
        return;
      }
    }
    setLocalError(null);
    onSubmit(messageId, questionnaire.id, answers);
    setTab('results');
  };

  return (
    <div
      className={`rounded-xl border p-3.5 ${
        isOwnBubble
          ? 'bg-slate-950/15 border-slate-900/20 text-slate-950'
          : 'bg-slate-950/80 border-cyan-400/35 text-slate-100'
      }`}
    >
      <div className="flex items-start justify-between gap-2 mb-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <ClipboardList className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span>{questionnaire.title}</span>
          </div>
          {questionnaire.description && (
            <p className="text-[11px] opacity-75 mt-0.5">{questionnaire.description}</p>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setTab('form')}
            className={`px-2 py-0.5 rounded text-[10px] font-mono transition cursor-pointer ${
              tab === 'form'
                ? 'bg-cyan-500/25 text-cyan-100 border border-cyan-400/45'
                : 'bg-slate-900/70 text-slate-400 border border-slate-700/70 hover:text-slate-200'
            }`}
          >
            {existingMine ? 'Edit' : 'Respond'}
          </button>
          <button
            type="button"
            onClick={() => setTab('results')}
            className={`px-2 py-0.5 rounded text-[10px] font-mono inline-flex items-center gap-1 transition cursor-pointer ${
              tab === 'results'
                ? 'bg-cyan-500/25 text-cyan-100 border border-cyan-400/45'
                : 'bg-slate-900/70 text-slate-400 border border-slate-700/70 hover:text-slate-200'
            }`}
          >
            <Users className="w-2.5 h-2.5" />
            Results ({submissions.length})
          </button>
        </div>
      </div>

      {tab === 'form' ? (
        <form onSubmit={handleSubmit} className="space-y-3">
          {questionnaire.questions.map((q, idx) => {
            const val = answers[q.id];
            return (
              <div
                key={q.id}
                className="rounded-lg border border-slate-800/80 bg-slate-900/50 p-2.5 space-y-1.5"
              >
                <div className="text-xs font-medium flex items-center gap-1">
                  <span className="font-mono text-[10px] text-cyan-300/80">{idx + 1}.</span>
                  <span>{q.prompt}</span>
                  {q.required && <span className="text-rose-400">*</span>}
                </div>

                {q.type === 'single_choice' && Array.isArray(q.options) && (
                  <div className="flex flex-wrap gap-1.5">
                    {q.options.map((opt) => {
                      const active = val === opt;
                      return (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: opt }))}
                          className={`px-2.5 py-1 rounded-md border text-[11px] transition cursor-pointer ${
                            active
                              ? 'border-cyan-400 bg-cyan-500/20 text-cyan-100 font-semibold'
                              : 'border-slate-700 bg-slate-950/60 text-slate-300 hover:border-cyan-400/50'
                          }`}
                        >
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                )}

                {q.type === 'multi_choice' && Array.isArray(q.options) && (
                  <div className="flex flex-wrap gap-1.5">
                    {q.options.map((opt) => {
                      const selectedArr = Array.isArray(val) ? val : [];
                      const active = selectedArr.includes(opt);
                      return (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => {
                            const next = active
                              ? selectedArr.filter((v) => v !== opt)
                              : [...selectedArr, opt];
                            setAnswers((prev) => ({ ...prev, [q.id]: next }));
                          }}
                          className={`px-2.5 py-1 rounded-md border text-[11px] inline-flex items-center gap-1 transition cursor-pointer ${
                            active
                              ? 'border-cyan-400 bg-cyan-500/20 text-cyan-100 font-semibold'
                              : 'border-slate-700 bg-slate-950/60 text-slate-300 hover:border-cyan-400/50'
                          }`}
                        >
                          {active ? <Check className="w-3 h-3" /> : null}
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                )}

                {q.type === 'rating' && (
                  <div className="flex items-center gap-1.5">
                    {Array.from(
                      { length: Math.max(2, (q.scaleMax ?? 5) - (q.scaleMin ?? 1) + 1) },
                      (_, i) => (q.scaleMin ?? 1) + i
                    ).map((num) => {
                      const active = Number(val) === num;
                      return (
                        <button
                          key={num}
                          type="button"
                          onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: num }))}
                          className={`w-7 h-7 rounded-md border font-mono text-xs transition cursor-pointer ${
                            active
                              ? 'border-cyan-400 bg-cyan-500/25 text-cyan-100 font-bold'
                              : 'border-slate-700 bg-slate-950/60 text-slate-300 hover:border-cyan-400/50'
                          }`}
                        >
                          {num}
                        </button>
                      );
                    })}
                  </div>
                )}

                {q.type === 'boolean' && (
                  <div className="flex items-center gap-1.5">
                    {[
                      { label: 'Yes', v: true },
                      { label: 'No', v: false },
                    ].map((opt) => {
                      const active = val === opt.v;
                      return (
                        <button
                          key={opt.label}
                          type="button"
                          onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: opt.v }))}
                          className={`px-3 py-1 rounded-md border text-[11px] transition cursor-pointer ${
                            active
                              ? 'border-cyan-400 bg-cyan-500/20 text-cyan-100 font-semibold'
                              : 'border-slate-700 bg-slate-950/60 text-slate-300 hover:border-cyan-400/50'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                )}

                {q.type === 'text' && (
                  <input
                    type="text"
                    value={typeof val === 'string' ? val : ''}
                    onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
                    placeholder={q.placeholder || 'Type your answer…'}
                    className="w-full px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-950/80 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
                  />
                )}
              </div>
            );
          })}

          {localError && <div className="text-[11px] text-rose-400">{localError}</div>}

          <div className="flex items-center justify-end gap-2">
            <button
              type="submit"
              disabled={!onSubmit || isBusy || questionnaire.status === 'closed'}
              className="px-3 py-1.5 rounded-md bg-cyan-500 text-slate-950 text-[11px] font-mono font-semibold uppercase tracking-wider inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
            >
              {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
              {existingMine ? 'Update Response' : 'Submit Response'}
            </button>
          </div>
        </form>
      ) : (
        <div className="space-y-2.5">
          {submissions.length === 0 ? (
            <div className="text-xs opacity-70 py-2">No responses yet — be the first to respond.</div>
          ) : (
            questionnaire.questions.map((q, idx) => {
              const answered = submissions
                .map((s) => ({
                  label: s.respondentLabel || s.respondentId,
                  val: s.answers?.[q.id],
                }))
                .filter((x) => x.val !== undefined && x.val !== null && x.val !== '');

              return (
                <div
                  key={q.id}
                  className="rounded-lg border border-slate-800/80 bg-slate-900/40 p-2.5 space-y-1.5"
                >
                  <div className="text-[11.5px] font-medium">
                    <span className="font-mono text-[10px] text-cyan-300/80 mr-1">{idx + 1}.</span>
                    {q.prompt}
                  </div>
                  {q.type === 'rating' && answered.length > 0 && (
                    <div className="text-[11px] font-mono text-cyan-300">
                      Avg:{' '}
                      {(
                        answered.reduce((acc, a) => acc + Number(a.val || 0), 0) / answered.length
                      ).toFixed(1)}{' '}
                      / {q.scaleMax ?? 5} ({answered.length} response{answered.length === 1 ? '' : 's'})
                    </div>
                  )}
                  <div className="space-y-1">
                    {answered.map((item, aIdx) => (
                      <div key={aIdx} className="text-[11px] flex items-start justify-between gap-2">
                        <span className="font-mono text-[10px] text-slate-400 shrink-0">
                          {item.label}:
                        </span>
                        <span className="text-right text-slate-100 break-words">
                          {Array.isArray(item.val)
                            ? item.val.join(', ')
                            : typeof item.val === 'boolean'
                              ? item.val
                                ? 'Yes'
                                : 'No'
                              : String(item.val)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};

export const RichChatMessage: React.FC<RichChatMessageProps> = ({
  messageId,
  body,
  contentFormat = 'markdown',
  polls = [],
  questionnaires = [],
  mentionedEntities = [],
  currentVoterId,
  votingPollKey,
  submittingQuestionnaireKey,
  onVotePoll,
  onSubmitQuestionnaire,
  onSelectEntityMention,
  onFocusBoardElement,
  onApplyBoardOps,
  boardOpsApplied = false,
  compact = false,
  isOwnBubble = false,
}) => {
  const parsedBoardOps = useMemo(() => parseBoardOpsFromText(body), [body]);
  const displayBody = parsedBoardOps.payloads.length > 0 ? parsedBoardOps.cleanedText : body;

  const effectiveFormat = useMemo(() => {
    if (contentFormat === 'html' || looksLikeHtmlFragment(displayBody)) return 'html';
    return 'markdown';
  }, [displayBody, contentFormat]);

  const sanitizedHtml = useMemo(() => {
    if (effectiveFormat !== 'html') return '';
    return sanitizeHtmlFragment(displayBody);
  }, [displayBody, effectiveFormat]);

  const markdownNodes = useMemo(() => {
    if (effectiveFormat === 'html') return null;
    return renderMarkdownBlocks(displayBody, isOwnBubble);
  }, [displayBody, effectiveFormat, isOwnBubble]);

  return (
    <div className={compact ? 'space-y-1.5 text-xs leading-relaxed' : 'space-y-2.5 text-sm leading-relaxed'}>
      {displayBody.trim().length > 0 &&
        (effectiveFormat === 'html' ? (
          <div
            className={`${HTML_RENDER_CLASSES} ${
              isOwnBubble ? 'text-slate-950' : 'text-slate-100'
            }`}
            dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
          />
        ) : (
          <div className="space-y-1">{markdownNodes}</div>
        ))}

      {parsedBoardOps.payloads.length > 0 && (
        <div className="space-y-2 pt-1">
          {parsedBoardOps.payloads.map((payload, idx) => (
            <div
              key={`${messageId}-ops-${idx}`}
              className="rounded-lg border border-sky-400/35 bg-sky-500/10 p-2.5 text-xs text-sky-50"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <LayoutGrid className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                  <span className="font-semibold truncate">
                    {payload.summary || `Board Plan (${payload.ops.length} op${payload.ops.length === 1 ? '' : 's'})`}
                  </span>
                </div>
                {onApplyBoardOps && (
                  <button
                    type="button"
                    onClick={() => onApplyBoardOps(payload)}
                    className={`shrink-0 inline-flex items-center gap-1 rounded px-2 py-1 text-[10.5px] font-semibold transition-colors cursor-pointer ${
                      boardOpsApplied
                        ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/35 hover:bg-emerald-500/30'
                        : 'bg-sky-400 text-[#07111e] hover:bg-sky-300'
                    }`}
                  >
                    {boardOpsApplied ? (
                      <>
                        <Check className="w-3 h-3" />
                        Re-apply
                      </>
                    ) : (
                      <>
                        <Play className="w-3 h-3" />
                        Apply
                      </>
                    )}
                  </button>
                )}
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1 text-[10px] text-sky-200/80">
                {payload.ops.slice(0, 6).map((op, i) => (
                  <span key={i} className="rounded bg-black/25 px-1.5 py-0.5 font-mono">
                    {op.op}
                    {op.title ? `: ${op.title}` : ''}
                  </span>
                ))}
                {payload.ops.length > 6 && (
                  <span className="opacity-70">+{payload.ops.length - 6} more</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {Array.isArray(mentionedEntities) && mentionedEntities.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {mentionedEntities.map((ent) => {
            const kind = String(ent.kind || '').toLowerCase();
            const isBoardEl = kind === 'board_element';
            const Icon = isBoardEl
              ? Box
              : kind === 'brain'
                ? Brain
                : kind === 'vision'
                  ? Eye
                  : kind === 'goal'
                    ? Target
                    : CheckSquare;
            const tone = isOwnBubble
              ? 'bg-slate-950/15 border-slate-900/25 text-slate-950 hover:bg-slate-950/25'
              : isBoardEl
                ? 'bg-sky-500/18 border-sky-400/40 text-sky-100 hover:bg-sky-500/28'
                : kind === 'brain'
                  ? 'bg-violet-500/15 border-violet-400/35 text-violet-100 hover:bg-violet-500/25'
                  : kind === 'vision'
                    ? 'bg-amber-500/15 border-amber-400/35 text-amber-100 hover:bg-amber-500/25'
                    : kind === 'goal'
                      ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-100 hover:bg-emerald-500/25'
                      : 'bg-sky-500/15 border-sky-400/35 text-sky-100 hover:bg-sky-500/25';
            return (
              <button
                key={`${ent.kind}:${ent.id}`}
                type="button"
                onClick={() => {
                  if (isBoardEl && ent.elementId && onFocusBoardElement) {
                    onFocusBoardElement(ent.elementId, ent.boardId);
                  } else {
                    onSelectEntityMention?.(ent);
                  }
                }}
                title={
                  isBoardEl
                    ? `Focus "${ent.title}" on Collaborate board`
                    : ent.description
                      ? `${ent.title} — ${ent.description} (click to reference in composer)`
                      : `${ent.kind}: ${ent.title} (click to reference in composer)`
                }
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-[10.5px] max-w-full transition cursor-pointer ${tone}`}
              >
                <Icon className="w-3 h-3 shrink-0 opacity-85" />
                <span className="uppercase tracking-wider text-[9px] font-bold opacity-75 shrink-0">
                  {isBoardEl ? 'board' : kind}
                </span>
                <span className="font-medium truncate max-w-[180px]">{ent.title}</span>
                {ent.status && (
                  <span className="text-[9px] px-1 py-0.2 rounded bg-black/20 opacity-80 shrink-0">
                    {ent.status}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {Array.isArray(polls) && polls.length > 0 && (
        <div className="space-y-2.5 pt-1">
          {polls.map((poll) => {
            const totalVotes = poll.options.reduce(
              (sum, opt) => sum + (Array.isArray(opt.votes) ? opt.votes.length : 0),
              0
            );
            return (
              <div
                key={poll.id}
                className={`rounded-xl border p-3 ${
                  isOwnBubble
                    ? 'bg-slate-950/15 border-slate-900/20 text-slate-950'
                    : 'bg-slate-950/75 border-indigo-400/30 text-slate-100'
                }`}
              >
                <div className="flex items-start justify-between gap-2 mb-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <BarChart3 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                    <span>{poll.question}</span>
                  </div>
                  <span className="text-[10px] opacity-75 shrink-0">
                    {poll.allowMultiple ? 'Multi-select' : 'Single choice'} · {totalVotes} vote
                    {totalVotes === 1 ? '' : 's'}
                  </span>
                </div>

                <div className="space-y-1.5">
                  {poll.options.map((opt) => {
                    const votes = Array.isArray(opt.votes) ? opt.votes : [];
                    const count = votes.length;
                    const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
                    const hasVoted = votes.some(
                      (v) => (typeof v === 'string' ? v : v.voterId) === currentVoterId
                    );
                    const pollKey = `${messageId}:${poll.id}:${opt.id}`;
                    const isBusy = votingPollKey === pollKey;

                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={!onVotePoll || isBusy}
                        onClick={() => onVotePoll?.(messageId, poll.id, opt.id)}
                        className={`relative w-full text-left rounded-lg border px-2.5 py-2 overflow-hidden transition cursor-pointer ${
                          hasVoted
                            ? 'border-indigo-400 bg-indigo-500/15'
                            : isOwnBubble
                              ? 'border-slate-900/20 bg-white/40 hover:bg-white/60'
                              : 'border-slate-700/80 bg-slate-900/60 hover:border-indigo-400/50'
                        }`}
                      >
                        <div
                          className={`absolute inset-y-0 left-0 transition-all duration-300 ${
                            hasVoted ? 'bg-indigo-500/25' : 'bg-cyan-500/15'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                        <div className="relative flex items-center justify-between gap-2 text-xs">
                          <span className="flex items-center gap-1.5 font-medium">
                            <span
                              className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                                hasVoted
                                  ? 'border-indigo-400 bg-indigo-500 text-white'
                                  : 'border-slate-500/70'
                              }`}
                            >
                              {hasVoted && <Check className="w-2.5 h-2.5" />}
                            </span>
                            <span>{opt.label}</span>
                          </span>
                          <span className="text-[11px] font-mono opacity-80 shrink-0">
                            {count} ({pct}%)
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {Array.isArray(questionnaires) && questionnaires.length > 0 && (
        <div className="space-y-2.5 pt-1">
          {questionnaires.map((qnr) => (
            <QuestionnaireCard
              key={qnr.id}
              messageId={messageId}
              questionnaire={qnr}
              currentVoterId={currentVoterId}
              isBusy={submittingQuestionnaireKey === `${messageId}:${qnr.id}`}
              isOwnBubble={isOwnBubble}
              onSubmit={onSubmitQuestionnaire}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export const AiModelBadge: React.FC<{
  displayName?: string;
  providerId?: string;
  contextWindow?: { priorCount?: number; forwardCount?: number };
}> = ({ displayName, providerId, contextWindow }) => {
  if (!displayName && !providerId) return null;
  const prior = contextWindow?.priorCount ?? 0;
  const forward = contextWindow?.forwardCount ?? 0;
  return (
    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-indigo-500/20 text-indigo-200 border border-indigo-400/30">
      <Sparkles className="w-2.5 h-2.5 text-indigo-300" />
      <span>{displayName || providerId}</span>
      {providerId && <span className="opacity-70">· {providerId}</span>}
      {(prior > 0 || forward > 0) && (
        <span className="opacity-60" title="Messages read before and after anchor">
          · -{prior}/+{forward} ctx
        </span>
      )}
    </span>
  );
};
