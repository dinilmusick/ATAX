import React from 'react';

function renderInlineMarkdown(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let partIdx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${partIdx++}`;
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key}
          className="rounded-xs bg-white/10 px-1 py-px text-[0.92em] text-white/95"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key} className="italic text-white/85">
          {token.slice(1, -1)}
        </em>,
      );
    } else {
      nodes.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export interface MasterStickyMarkdownProps {
  markdown: string;
}

/**
 * Pure React monochrome Markdown renderer for Master Service sticky notes.
 * Renders headings (#, ##, ###), bold, italic, inline code, blockquotes,
 * horizontal rules, checkboxes, bullet lists, and numbered lists with zero HTML injection.
 */
export function MasterStickyMarkdown({ markdown }: MasterStickyMarkdownProps) {
  const trimmed = markdown.trim();
  if (!trimmed) {
    return (
      <p className="text-[11px] leading-snug text-white/35 select-none">
        Click to write Markdown…
      </p>
    );
  }

  const lines = markdown.replace(/\r\n/g, '\n').split('\n');

  return (
    <div className="space-y-1 text-[12px] leading-snug text-white/86 break-words">
      {lines.map((rawLine, idx) => {
        const line = rawLine.trimEnd();
        const key = `md-${idx}`;

        if (!line.trim()) {
          return <div key={key} className="h-1.5" aria-hidden="true" />;
        }

        if (/^---+$/.test(line.trim())) {
          return <hr key={key} className="my-1.5 border-white/15" />;
        }

        const headingMatch = line.match(/^(#{1,3})\s+(.*)$/);
        if (headingMatch) {
          const level = headingMatch[1].length;
          const content = renderInlineMarkdown(headingMatch[2], key);
          if (level === 1) {
            return (
              <h1
                key={key}
                className="font-sans text-[13px] font-semibold tracking-tight text-white leading-tight pb-0.5 border-b border-white/10"
                style={{ fontFamily: 'var(--atax-theme-font-body)' }}
              >
                {content}
              </h1>
            );
          }
          if (level === 2) {
            return (
              <h2
                key={key}
                className="font-sans text-[12px] font-semibold text-white/95 leading-tight pt-0.5"
                style={{ fontFamily: 'var(--atax-theme-font-body)' }}
              >
                {content}
              </h2>
            );
          }
          return (
            <h3
              key={key}
              className="font-sans text-[10px] font-semibold uppercase tracking-[0.06em] text-white/75 pt-0.5"
              style={{ fontFamily: 'var(--atax-theme-font-body)' }}
            >
              {content}
            </h3>
          );
        }

        const checkMatch = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*)$/);
        if (checkMatch) {
          const checked = checkMatch[1].toLowerCase() === 'x';
          return (
            <div key={key} className="flex items-start gap-1.5">
              <span
                aria-hidden="true"
                className={`mt-0.5 inline-flex h-3 w-3 shrink-0 items-center justify-center rounded-[2px] border text-[8px] leading-none ${
                  checked
                    ? 'border-white/60 bg-white/25 text-white'
                    : 'border-white/35 text-transparent'
                }`}
              >
                ✓
              </span>
              <span className={checked ? 'line-through text-white/45' : 'text-white/85'}>
                {renderInlineMarkdown(checkMatch[2], key)}
              </span>
            </div>
          );
        }

        const bulletMatch = line.match(/^\s*[-*]\s+(.*)$/);
        if (bulletMatch) {
          return (
            <div key={key} className="flex items-start gap-1.5 pl-0.5">
              <span aria-hidden="true" className="text-white/45 select-none leading-snug">
                •
              </span>
              <span className="min-w-0 flex-1">{renderInlineMarkdown(bulletMatch[1], key)}</span>
            </div>
          );
        }

        const orderedMatch = line.match(/^\s*(\d+)\.\s+(.*)$/);
        if (orderedMatch) {
          return (
            <div key={key} className="flex items-start gap-1.5">
              <span
                aria-hidden="true"
                className="text-[11px] tabular-nums text-white/50 shrink-0 select-none"
              >
                {orderedMatch[1]}.
              </span>
              <span className="min-w-0 flex-1">{renderInlineMarkdown(orderedMatch[2], key)}</span>
            </div>
          );
        }

        const quoteMatch = line.match(/^>\s?(.*)$/);
        if (quoteMatch) {
          return (
            <blockquote
              key={key}
              className="border-l border-white/25 pl-2 italic text-white/68"
            >
              {renderInlineMarkdown(quoteMatch[1], key)}
            </blockquote>
          );
        }

        return <p key={key}>{renderInlineMarkdown(line, key)}</p>;
      })}
    </div>
  );
}
