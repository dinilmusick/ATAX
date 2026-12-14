import React, { useMemo, useState } from 'react';
import { BarChart3, Brain, Check, CheckSquare, Copy, Eye, Sparkles, Target } from 'lucide-react';

export interface MentionedEntityRef {
  id: string;
  kind: 'brain' | 'vision' | 'goal' | 'task' | string;
  subkind?: string | null;
  handle: string;
  title: string;
  status?: string | null;
  nodeKey?: string | null;
  description?: string;
  tags?: string[];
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

export interface RichChatMessageProps {
  messageId: string;
  body: string;
  contentFormat?: 'plain_text' | 'markdown' | 'html' | string;
  polls?: ChatPoll[];
  mentionedEntities?: MentionedEntityRef[];
  currentVoterId: string;
  votingPollKey?: string | null;
  onVotePoll?: (messageId: string, pollId: string, optionId: string) => void;
  isOwnBubble?: boolean;
}

const ALLOWED_HTML_TAGS = new Set([
  'div', 'span', 'p', 'br', 'hr',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'strong', 'b', 'em', 'i', 'u', 's', 'del', 'mark', 'small', 'sub', 'sup',
  'code', 'pre', 'blockquote',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
  'a', 'details', 'summary', 'section', 'article', 'header', 'footer',
]);

const ALLOWED_HTML_ATTRS = new Set([
  'href', 'title', 'colspan', 'rowspan', 'open', 'align',
]);

function isSafeHref(url: string): boolean {
  const trimmed = url.trim().toLowerCase();
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('mailto:')
  );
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
    if (tag === 'script' || tag === 'style' || tag === 'iframe' || tag === 'object' || tag === 'embed' || tag === 'form') {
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
      } else {
        attrs.push(`${name}="${attr.value.replace(/"/g, '&quot;')}"`);
      }
    }
    const attrStr = attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
    if (tag === 'br' || tag === 'hr') {
      return `<${tag}${attrStr} />`;
    }
    return `<${tag}${attrStr}>${childrenHtml}</${tag}>`;
  };

  return Array.from(root.childNodes).map(walk).join('');
}

function renderInlineMarkdown(text: string, keyPrefix: string, isOwnBubble: boolean): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Matches: `code`, **bold**, *italic*, ~~strike~~, [label](url), @model / @brain:id, or #vision:/#goal:/#task:
  const tokenRegex =
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|\[[^\]]+\]\((https?:\/\/[^\s)]+)\)|(^|\s)[@#][A-Za-z0-9._:/-]{2,96})/g;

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
        className={`my-2 rounded-xl border p-3 text-xs leading-relaxed atax-rich-html ${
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
          className="inline-flex items-center gap-1 hover:text-cyan-300 transition"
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

function renderMarkdownBlocks(markdown: string, isOwnBubble: boolean): React.ReactNode[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fenceMatch = /^```([A-Za-z0-9_-]*)\s*$/.exec(line.trim());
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

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Heading
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line.trim());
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

    // Table (header | separator | rows)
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

    // Blockquote
    if (line.trim().startsWith('>')) {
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

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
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

    // Ordered list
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

    // Paragraph (collect consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i].trim()) &&
      !/^(#{1,4})\s+/.test(lines[i].trim()) &&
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

export const RichChatMessage: React.FC<RichChatMessageProps> = ({
  messageId,
  body,
  contentFormat = 'markdown',
  polls = [],
  mentionedEntities = [],
  currentVoterId,
  votingPollKey,
  onVotePoll,
  isOwnBubble = false,
}) => {
  const sanitizedHtml = useMemo(() => {
    if (contentFormat !== 'html') return '';
    return sanitizeHtmlFragment(body);
  }, [body, contentFormat]);

  const markdownNodes = useMemo(() => {
    if (contentFormat === 'html' || contentFormat === 'plain_text') return null;
    return renderMarkdownBlocks(body, isOwnBubble);
  }, [body, contentFormat, isOwnBubble]);

  return (
    <div className="space-y-2.5 text-sm leading-relaxed">
      {contentFormat === 'html' ? (
        <div
          className={`atax-rich-html prose-sm max-w-none break-words [&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:border-slate-700/50 [&_th]:px-2 [&_th]:py-1 [&_td]:border [&_td]:border-slate-700/40 [&_td]:px-2 [&_td]:py-1 [&_a]:underline [&_ul]:list-disc [&_ul]:pl-4 [&_ol]:list-decimal [&_ol]:pl-4 ${
            isOwnBubble ? 'text-slate-950' : 'text-slate-100'
          }`}
          dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
        />
      ) : contentFormat === 'plain_text' ? (
        <div className="whitespace-pre-wrap break-words">
          {renderInlineMarkdown(body, `plain-${messageId}`, isOwnBubble)}
        </div>
      ) : (
        <div className="space-y-1">{markdownNodes}</div>
      )}

      {Array.isArray(mentionedEntities) && mentionedEntities.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {mentionedEntities.map((ent) => {
            const kind = String(ent.kind || '').toLowerCase();
            const Icon =
              kind === 'brain'
                ? Brain
                : kind === 'vision'
                  ? Eye
                  : kind === 'goal'
                    ? Target
                    : CheckSquare;
            const tone = isOwnBubble
              ? 'bg-slate-950/15 border-slate-900/25 text-slate-950'
              : kind === 'brain'
                ? 'bg-violet-500/15 border-violet-400/35 text-violet-100'
                : kind === 'vision'
                  ? 'bg-amber-500/15 border-amber-400/35 text-amber-100'
                  : kind === 'goal'
                    ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-100'
                    : 'bg-sky-500/15 border-sky-400/35 text-sky-100';
            return (
              <div
                key={`${ent.kind}:${ent.id}`}
                title={ent.description ? `${ent.title} — ${ent.description}` : `${ent.kind}: ${ent.title}`}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] max-w-full ${tone}`}
              >
                <Icon className="w-3 h-3 shrink-0 opacity-85" />
                <span className="uppercase tracking-wider text-[9px] font-bold opacity-75 shrink-0">
                  {kind}
                </span>
                <span className="font-medium truncate max-w-[200px]">{ent.title}</span>
                {ent.status && (
                  <span className="text-[9px] px-1 py-0.2 rounded bg-black/20 opacity-80 shrink-0">
                    {ent.status}
                  </span>
                )}
              </div>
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
                        className={`relative w-full text-left rounded-lg border px-2.5 py-2 overflow-hidden transition ${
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
