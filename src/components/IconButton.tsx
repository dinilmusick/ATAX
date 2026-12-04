import React from 'react';
import { Button, type ButtonSize, type ButtonVariant } from './ui/Button';
import { cn } from '../utils/cn';

interface IconButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'size'> {
  label: string;
  active?: boolean;
  tooltipSide?: 'top' | 'bottom' | 'left' | 'right';
  variant?: ButtonVariant;
  size?: Extract<ButtonSize, 'icon2xs' | 'iconXs' | 'iconSm' | 'icon' | 'iconLg'>;
  themeSurface?: 'button' | 'tile' | false;
  children: React.ReactNode;
}

export function IconButton({
  label,
  active = false,
  tooltipSide = 'bottom',
  variant = 'default',
  size = 'iconLg',
  themeSurface,
  className,
  children,
  ...props
}: IconButtonProps) {
  const tooltipPos =
    tooltipSide === 'top'
      ? 'bottom-full left-1/2 -translate-x-1/2 mb-2'
      : tooltipSide === 'left'
      ? 'right-full top-1/2 -translate-y-1/2 mr-2'
      : tooltipSide === 'right'
      ? 'left-full top-1/2 -translate-y-1/2 ml-2'
      : 'top-full left-1/2 -translate-x-1/2 mt-2';

  return (
    <div className="relative inline-flex items-center justify-center">
      <Button
        variant={variant}
        size={size}
        active={active}
        themeSurface={themeSurface}
        aria-label={label}
        aria-pressed={active || undefined}
        className={cn('peer relative', className)}
        {...props}
      >
        {children}
      </Button>
      <span
        role="tooltip"
        className={cn(
          'pointer-events-none absolute z-50 whitespace-nowrap bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-text)] border border-[var(--atax-theme-node-border)] shadow-md px-2.5 py-1 atax-text-small font-medium tracking-wide rounded-xs opacity-0 peer-hover:opacity-100 peer-focus-visible:opacity-100 transition-opacity duration-150',
          tooltipPos
        )}
      >
        {label}
      </span>
    </div>
  );
}
