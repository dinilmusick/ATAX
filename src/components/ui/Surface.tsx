import React from 'react';
import { cn } from '../../utils/cn';

export type SurfaceVariant = 'panel' | 'section' | 'card' | 'tile';

export interface SurfaceProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: SurfaceVariant;
  themeSurface?: 'panel' | 'section' | 'tile' | false;
}

const SURFACE_CLASSES: Record<SurfaceVariant, string> = {
  panel:
    'bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] rounded-sm shadow-2xl',
  section:
    'bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] rounded-sm',
  card:
    'bg-[var(--atax-theme-canvas-panel-strong)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] rounded-sm',
  tile:
    'bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-node-text)] rounded-sm',
};

export const Surface = React.forwardRef<HTMLDivElement, SurfaceProps>(function Surface(
  { variant = 'section', themeSurface, className, children, ...props },
  ref
) {
  const resolvedSurface =
    themeSurface === false
      ? undefined
      : themeSurface ?? (variant === 'card' ? undefined : variant);

  return (
    <div
      ref={ref}
      data-theme-surface={resolvedSurface}
      className={cn(SURFACE_CLASSES[variant], className)}
      {...props}
    >
      {children}
    </div>
  );
});

export interface FieldControlProps {
  className?: string;
}

export const TextInput = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(function TextInput({ className, ...props }, ref) {
  return (
    <input
      ref={ref}
      className={cn(
        'w-full min-w-0 max-w-full box-border bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] placeholder-[var(--atax-theme-text-muted)] px-3 py-2 rounded-sm focus:outline-none focus:border-[var(--atax-theme-accent)] disabled:opacity-60',
        className
      )}
      {...props}
    />
  );
});

export const SelectInput = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement>
>(function SelectInput({ className, children, ...props }, ref) {
  return (
    <select
      ref={ref}
      className={cn(
        'w-full min-w-0 max-w-full box-border bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] px-3 py-2 rounded-sm focus:outline-none focus:border-[var(--atax-theme-accent)] disabled:opacity-60',
        className
      )}
      {...props}
    >
      {children}
    </select>
  );
});

export const TextAreaInput = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(function TextAreaInput({ className, ...props }, ref) {
  return (
    <textarea
      ref={ref}
      className={cn(
        'w-full min-w-0 max-w-full box-border bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] placeholder-[var(--atax-theme-text-muted)] px-3 py-2 rounded-sm focus:outline-none focus:border-[var(--atax-theme-accent)] disabled:opacity-60',
        className
      )}
      {...props}
    />
  );
});
