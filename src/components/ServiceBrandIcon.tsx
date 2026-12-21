import React from 'react';

export interface ServiceBrandIconProps {
  providerId: string;
  className?: string;
  title?: string;
}

const BRAND_MATCHERS: Array<{ id: string; pattern: RegExp }> = [
  { id: 'github', pattern: /\bgithub\b|api\.github\.com|ghcr\.io/i },
  { id: 'gitlab', pattern: /\bgitlab\b|gitlab\.com/i },
  { id: 'circleci', pattern: /\bcircleci\b|circle-ci/i },
  { id: 'azure_devops', pattern: /azure[\s_-]*devops|dev\.azure\.com|visualstudio\.com/i },
  { id: 'buildkite', pattern: /\bbuildkite\b|buildkite\.com/i },
  { id: 'semaphore', pattern: /\bsemaphore\b|semaphoreci\.com/i },
  { id: 'appveyor', pattern: /\bappveyor\b|ci\.appveyor\.com/i },
  { id: 'bitbucket', pattern: /\bbitbucket\b|bitbucket\.org/i },
  { id: 'gitea', pattern: /\bgitea\b|gitea\.com|gitea\.io/i },
  { id: 'cloudflare', pattern: /\bcloudflare\b|workers\.dev|pages\.dev/i },
  { id: 'vercel', pattern: /\bvercel\b|vercel\.com/i },
  { id: 'render', pattern: /\brender\b|onrender\.com/i },
  { id: 'google_cloud', pattern: /google[\s_-]*cloud|\bgcp\b|cloud\.google\.com|run\.app/i },
  { id: 'google', pattern: /\bgoogle\b|\bgemini\b|aistudio\.google|generativelanguage\.googleapis/i },
  { id: 'fly', pattern: /\bfly\.io\b|\bflyio\b|\bflyctl\b|\bfly\b/i },
  { id: 'northflank', pattern: /\bnorthflank\b/i },
  { id: 'neon', pattern: /\bneon\b|neon\.tech/i },
  { id: 'supabase', pattern: /\bsupabase\b|supabase\.co/i },
  { id: 'backblaze_b2', pattern: /backblaze|\bb2\b|backblazeb2\.com/i },
  { id: 'tigris', pattern: /\btigris\b|tigris\.dev/i },
  { id: 'firebase', pattern: /\bfirebase\b|firebasestorage\.app/i },
  { id: 'railway', pattern: /\brailway\b|railway\.app/i },
  { id: 'koyeb', pattern: /\bkoyeb\b/i },
  { id: 'groq', pattern: /\bgroq\b|api\.groq\.com/i },
  { id: 'cerebras', pattern: /\bcerebras\b/i },
  { id: 'together', pattern: /\btogether\b|together\.xyz/i },
  { id: 'nvidia', pattern: /\bnvidia\b|\bnim\b|integrate\.api\.nvidia/i },
  { id: 'openrouter', pattern: /\bopenrouter\b|openrouter\.ai/i },
  { id: 'huggingface', pattern: /hugging[\s_-]*face|\bhf\b|huggingface\.co/i },
  { id: 'anthropic', pattern: /\banthropic\b|\bclaude\b|api\.anthropic\.com/i },
  { id: 'openai', pattern: /\bopenai\b|\bgpt\b|api\.openai\.com/i },
];

export function matchServiceBrandFromText(text?: string | null): string | null {
  if (!text) return null;
  const normalized = String(text).trim();
  if (!normalized) return null;
  for (const matcher of BRAND_MATCHERS) {
    if (matcher.pattern.test(normalized)) {
      return matcher.id;
    }
  }
  return null;
}

export const ServiceBrandIcon: React.FC<ServiceBrandIconProps> = ({
  providerId,
  className = 'w-8 h-8',
  title,
}) => {
  const id = String(providerId || '').trim().toLowerCase();
  const a11y = title ? { role: 'img' as const, 'aria-label': title } : { 'aria-hidden': true as const };

  switch (id) {
    case 'github':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} {...a11y}>
          <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
        </svg>
      );

    case 'gitlab':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#E24329" d="M23.6 13.7 22.28 9.6 19.65 1.5a.46.46 0 0 0-.88 0L16.14 9.6H7.86L5.23 1.5a.46.46 0 0 0-.88 0L1.72 9.6.4 13.7a.93.93 0 0 0 .34 1.04L12 22.92l11.26-8.18a.93.93 0 0 0 .34-1.04z" />
          <path fill="#FC6D26" d="m12 22.92 4.14-13.32H7.86L12 22.92z" />
          <path fill="#FCA326" d="M1.72 9.6.4 13.7a.93.93 0 0 0 .34 1.04L12 22.92 1.72 9.6zM22.28 9.6l1.32 4.1a.93.93 0 0 1-.34 1.04L12 22.92 22.28 9.6z" />
        </svg>
      );

    case 'circleci':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} {...a11y}>
          <path d="M9.13 12a2.87 2.87 0 1 1 5.74 0 2.87 2.87 0 0 1-5.74 0Zm2.87-12C6.65 0 2.13 3.5.56 8.33a.62.62 0 0 0 .59.8h4.57a.62.62 0 0 0 .55-.35 6.47 6.47 0 1 1 0 6.44.62.62 0 0 0-.55-.35H1.15a.62.62 0 0 0-.59.8C2.13 20.5 6.65 24 12 24c6.63 0 12-5.37 12-12S18.63 0 12 0Z" />
        </svg>
      );

    case 'azure_devops':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#0078D4" d="M22.5 4.8v14.15l-5.6 4.05-8.9-3.25v3.2L3.1 16.5l14.75 1.15V5.3L22.5 4.8Zm-5.15-.55L10.3 1.25v3.4L3.85 6.6 1.5 9.65v6.8l3.55 1.5V9.1l12.3-4.85Z" />
        </svg>
      );

    case 'bitbucket':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#2684FF" d="M2.65 3A.77.77 0 0 0 1.9 3.9l2.72 16.47a1.05 1.05 0 0 0 1.03.88h13a.77.77 0 0 0 .77-.65L22.1 3.9a.77.77 0 0 0-.76-.9H2.65Zm11.77 11.95H9.6l-1.3-6.77h7.4l-1.28 6.77Z" />
        </svg>
      );

    case 'gitea':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#609926" d="M4.2 7.2h12.8c.55 0 1 .45 1 1v4.4c0 3.7-2.8 6.7-6.4 6.7S5.2 16.3 5.2 12.6V8.2c0-.55-.45-1-1-1Zm13.8 1.5h1.5a2.3 2.3 0 0 1 0 4.6H18v-1.6h1.5a.7.7 0 0 0 0-1.4H18V8.7Z" />
          <path fill="#FFFFFF" d="M11.6 9.5a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2Zm0 4.3a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2Zm2.8-2.2a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2Z" />
        </svg>
      );

    case 'buildkite':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#30F2A2" d="M2 6.5 9.3 10.1v7.4L2 13.9V6.5Zm14.7 0L24 10.1l-7.3 3.8V6.5Z" />
          <path fill="#14CC80" d="M16.7 6.5 9.3 10.1v7.4l7.4-3.6V6.5Zm0 7.4L24 10.1v7.4l-7.3 3.7v-7.3Z" />
        </svg>
      );

    case 'semaphore':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#00A569" d="M3.5 7.5A4.5 4.5 0 0 1 8 3h8a4.5 4.5 0 0 1 0 9H8a4.5 4.5 0 0 1-4.5-4.5Z" />
          <path fill="#19A974" d="M3.5 16.5A4.5 4.5 0 0 1 8 12h8a4.5 4.5 0 0 1 0 9H8a4.5 4.5 0 0 1-4.5-4.5Z" />
          <circle cx="8" cy="7.5" r="2.1" fill="#FFFFFF" />
          <circle cx="16" cy="16.5" r="2.1" fill="#FFFFFF" />
        </svg>
      );

    case 'appveyor':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#00B3E0" d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm0 3.2a6.8 6.8 0 0 1 6.55 5.05l-4.6 1.25a2.1 2.1 0 1 0-1.95 2.88 2.08 2.08 0 0 0 1.48-.62l3.45 3.3A6.8 6.8 0 1 1 12 5.2Z" />
        </svg>
      );

    case 'cloudflare':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#F38020" d="M16.51 17.65H4.15a3.15 3.15 0 0 1-.4-6.27A4.9 4.9 0 0 1 13.07 8.4a3.6 3.6 0 0 1 4.4 2.75 3.18 3.18 0 0 1-.96 6.5Z" />
          <path fill="#FAAE40" d="M18.9 11.55a2.6 2.6 0 0 1 1.75 4.9 3.18 3.18 0 0 1-3.14 1.2h-1a3.18 3.18 0 0 0 2.39-6.1Z" />
        </svg>
      );

    case 'vercel':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} {...a11y}>
          <path d="M12 2.25 23 21.25H1L12 2.25Z" />
        </svg>
      );

    case 'render':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} {...a11y}>
          <path d="M18.26 2.25a4.5 4.5 0 0 0-4.46 3.98c-.31 2.27-2.26 4.02-4.62 4.02H5.5a4.5 4.5 0 0 0-4.5 4.5v7h6.5v-4.5a2 2 0 0 1 2-2h4.24a4.5 4.5 0 0 0 4.5-4.5v-4a4.5 4.5 0 0 0 .02-4.5Z" />
        </svg>
      );

    case 'google_cloud':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#EA4335" d="M15.14 7.72a5.5 5.5 0 0 0-8.9 2.2L3.55 7.95A8.95 8.95 0 0 1 17.6 5.2l-2.46 2.52Z" />
          <path fill="#4285F4" d="M19.86 10.67A5.15 5.15 0 0 1 18.85 20H12.2v-3.35h6.55a1.85 1.85 0 0 0 .18-3.68l-.92-.12-.22-.9a5.52 5.52 0 0 0-2.65-4.23l2.46-2.52a8.9 8.9 0 0 1 2.26 5.47Z" />
          <path fill="#FBBC05" d="M6.24 9.92a5.54 5.54 0 0 0-.29 1.78v.78l-.78.18A2.85 2.85 0 0 0 5.8 18.2H8V21.5H5.8a6.15 6.15 0 0 1-2.25-11.88l2.69.3Z" />
          <path fill="#34A853" d="M12.2 16.65V20H8v-3.35h4.2Z" />
        </svg>
      );

    case 'google':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#4285F4" d="M23.52 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.46a5.52 5.52 0 0 1-2.4 3.62v3.01h3.88c2.27-2.09 3.58-5.17 3.58-8.82Z" />
          <path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.94-2.91l-3.88-3.01c-1.07.72-2.45 1.15-4.06 1.15-3.13 0-5.78-2.11-6.72-4.96H1.28v3.11A12 12 0 0 0 12 24Z" />
          <path fill="#FBBC05" d="M5.28 14.27A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.38-2.27V6.62H1.28A12 12 0 0 0 0 12c0 1.94.46 3.77 1.28 5.38l4-3.11Z" />
          <path fill="#EA4335" d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0 7.31 0 3.25 2.69 1.28 6.62l4 3.11C6.22 6.88 8.87 4.77 12 4.77Z" />
        </svg>
      );

    case 'fly':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#8B5CF6" d="M12 1.5c-4.7 0-8.2 3.45-8.2 8.15 0 4.35 3.35 8.1 6.7 10.65v1.95h3v-1.95c3.35-2.55 6.7-6.3 6.7-10.65C20.2 4.95 16.7 1.5 12 1.5Zm0 10.8a3.1 3.1 0 1 1 0-6.2 3.1 3.1 0 0 1 0 6.2Z" />
        </svg>
      );

    case 'northflank':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#3B82F6" d="M4 20V4h3.8l7.6 10.2V4H19v16h-3.8L7.6 9.8V20H4Z" />
          <path fill="#93C5FD" d="M15.4 4H19l-3.6 4.8V4Z" />
        </svg>
      );

    case 'neon':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#00E599" d="M4.2 3h11.3A4.5 4.5 0 0 1 20 7.5v11.3a2.2 2.2 0 0 1-3.82 1.48l-3.96-4.42V20.5A1.5 1.5 0 0 1 10.72 22H4.2A2.2 2.2 0 0 1 2 19.8V5.2A2.2 2.2 0 0 1 4.2 3Zm2.8 5v9.2h2.2V10.6l5.6 6.2V8H12.6v5.2L7.4 8H7Z" />
        </svg>
      );

    case 'backblaze_b2':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#E21E29" d="M12.6 2.2c.4 2.7-1.1 4.6-2.8 6.4-1.4 1.5-2.8 3-2.8 5.4a5.2 5.2 0 0 0 5.1 5.2c3.2 0 5.5-2.4 5.5-5.7 0-2.6-1.3-4.7-2.6-6.2-.1 1.6-.8 2.6-1.9 3.1.8-2.3.7-5.6-.5-8.2Z" />
          <path fill="#FF6B57" d="M12.1 19.2a2.9 2.9 0 0 1-2.9-2.9c0-1.5 1-2.5 2-3.5.7 1.1 1.7 1.9 2.4 2.8.5.7.9 1.4.9 2.2 0 1-.8 1.4-2.4 1.4Z" />
        </svg>
      );

    case 'tigris':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#F59E0B" d="M3.5 7.2 12 2.5l8.5 4.7v9.6L12 21.5l-8.5-4.7V7.2Z" />
          <path fill="#1F2937" d="M7.2 9.4h9.6v2.1H13v6.5h-2.2v-6.5H7.2V9.4Z" />
        </svg>
      );

    case 'firebase':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#FFA000" d="M4.6 18.2 7.2 3.3c.1-.6.9-.7 1.2-.2l3 5.7-6.8 9.4Z" />
          <path fill="#F57F17" d="m4.6 18.2 9.7-9.6 2.6 5.1L4.6 18.2Z" />
          <path fill="#FFCA28" d="M19.4 18.2 17.5 6.8c-.1-.5-.7-.7-1.1-.4L4.6 18.2l7 3.9c.3.2.7.2 1 0l6.8-3.9Z" />
        </svg>
      );

    case 'supabase':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#3ECF8E" d="M13.3 21.82c-.57.72-1.72.33-1.73-.59l-.2-10.73h8.83c1.6 0 2.49 1.85 1.5 3.1l-8.4 8.22Z" />
          <path fill="#249361" d="M10.7 2.18c.57-.72 1.72-.33 1.73.59l.11 10.73H3.8c-1.6 0-2.49-1.85-1.5-3.1L10.7 2.18Z" />
        </svg>
      );

    case 'railway':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} {...a11y}>
          <path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm5.6 10.8H8.8a3.2 3.2 0 0 1-2.55-1.26l.93-2.54h9.54a6.4 6.4 0 0 1 .88 3.8Zm-11.9 1.6h11.3a6.5 6.5 0 0 1-1.38 2.1H6.68a6.6 6.6 0 0 1-.98-2.1Zm1.3 3.6h7.2a6.4 6.4 0 0 1-7.2 0Z" />
        </svg>
      );

    case 'koyeb':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} {...a11y}>
          <path d="M12 2 2.5 7.5v9L12 22l9.5-5.5v-9L12 2Zm0 3.3 6.2 3.6L12 12.5 5.8 8.9 12 5.3ZM5 11.4l5.8 3.3v5.1L5 16.5v-5.1Zm8.2 8.4v-5.1l5.8-3.3v5.1l-5.8 3.3Z" />
        </svg>
      );

    case 'groq':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#F55036" d="M12 2a10 10 0 1 0 10 10h-3.4A6.6 6.6 0 1 1 12 5.4c2.1 0 3.98.98 5.19 2.5H13.5v3.2h8.2V2.9h-3.1v2.26A9.95 9.95 0 0 0 12 2Z" />
        </svg>
      );

    case 'cerebras':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#F97316" d="M12 2.5 20.5 7.4v9.2L12 21.5 3.5 16.6V7.4L12 2.5Zm0 3.4-5.6 3.2v5.8L12 18.1l5.6-3.2V9.1L12 5.9Zm0 3.1a3 3 0 1 1 0 6 3 3 0 0 1 0-6Z" />
        </svg>
      );

    case 'together':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <circle cx="8" cy="7.5" r="3.2" fill="#3B82F6" />
          <circle cx="16" cy="7.5" r="3.2" fill="#60A5FA" />
          <circle cx="8" cy="16.5" r="3.2" fill="#2563EB" />
          <circle cx="16" cy="16.5" r="3.2" fill="#93C5FD" />
        </svg>
      );

    case 'nvidia':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#76B900" d="M2 12c2.5-4.3 6.3-6.5 10.6-6.5 4.8 0 8.5 2.7 9.4 6.5-.9 3.8-4.6 6.5-9.4 6.5-2.9 0-5.4-.8-7.4-2.3l1.7-1.9c1.5 1 3.5 1.6 5.7 1.6 3 0 5.5-1.4 6.4-3.9-.9-2.5-3.4-3.9-6.4-3.9-3.1 0-5.8 1.5-7.4 4.1L2 12Zm10.6-2.4a2.4 2.4 0 1 1 0 4.8 2.4 2.4 0 0 1 0-4.8Z" />
        </svg>
      );

    case 'openrouter':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <path fill="#6366F1" d="M4 12h6.5l3.5-4.5H20m-9.5 4.5 3.5 4.5H20" stroke="#6366F1" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="4" cy="12" r="2.2" fill="#6366F1" />
          <circle cx="20" cy="7.5" r="2.2" fill="#818CF8" />
          <circle cx="20" cy="16.5" r="2.2" fill="#818CF8" />
        </svg>
      );

    case 'huggingface':
      return (
        <svg viewBox="0 0 24 24" className={className} {...a11y}>
          <circle cx="12" cy="11.5" r="8.5" fill="#FFD21E" />
          <circle cx="9.2" cy="10" r="1.15" fill="#1F2937" />
          <circle cx="14.8" cy="10" r="1.15" fill="#1F2937" />
          <path fill="none" stroke="#1F2937" strokeWidth="1.4" strokeLinecap="round" d="M8.8 13.6c.9 1.3 2 1.9 3.2 1.9s2.3-.6 3.2-1.9" />
          <path fill="#FF9D00" d="M5.5 15.8c-1.1 0-2 .9-2 2 0 1.4 1.6 2.5 3.6 2.5.9 0 1.7-.3 2.2-.8-.3-2.1-1.9-3.7-3.8-3.7Zm13 0c1.1 0 2 .9 2 2 0 1.4-1.6 2.5-3.6 2.5-.9 0-1.7-.3-2.2-.8.3-2.1 1.9-3.7 3.8-3.7Z" />
        </svg>
      );

    case 'anthropic':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} {...a11y}>
          <path d="M13.82 4h3.22L22 20h-3.15l-1.08-3.5h-4.65L12.04 20H8.9L13.82 4Zm.46 9.85h3.3l-1.65-5.35-1.65 5.35ZM7.05 4h3.1L12 10.1 8.85 20H5.7L10.2 6.8 5.2 20H2L7.05 4Z" />
        </svg>
      );

    case 'openai':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} {...a11y}>
          <path d="M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9A5.98 5.98 0 0 0 13.26 24a6.06 6.06 0 0 0 5.77-4.21 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.75-7.07Zm-9.02 12.6a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.79.79 0 0 0 .39-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.49 4.5Zm-9.66-4.13a4.47 4.47 0 0 1-.54-3.01l.14.08 4.78 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06L9.74 19.95a4.5 4.5 0 0 1-6.14-1.66ZM2.34 7.9a4.48 4.48 0 0 1 2.37-1.97V11.6a.77.77 0 0 0 .39.68l5.81 3.35-2.02 1.17a.08.08 0 0 1-.07 0l-4.83-2.79A4.5 4.5 0 0 1 2.34 7.9Zm16.6 3.86-5.84-3.37 2.02-1.16a.08.08 0 0 1 .07 0l4.83 2.79a4.49 4.49 0 0 1-.68 8.1v-5.68a.79.79 0 0 0-.4-.68Zm2.01-3.02-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.66ZM8.31 12.86l-2.02-1.16a.08.08 0 0 1-.04-.06V6.06a4.5 4.5 0 0 1 7.38-3.45l-.14.08L8.7 5.45a.79.79 0 0 0-.39.68v6.73Zm1.1-2.37 2.6-1.5 2.6 1.5v3l-2.6 1.5-2.6-1.5v-3Z" />
        </svg>
      );

    default:
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className={className} {...a11y}>
          <rect x="4" y="4" width="16" height="16" rx="3" />
          <path d="M9 12h6M12 9v6" strokeLinecap="round" />
        </svg>
      );
  }
};
