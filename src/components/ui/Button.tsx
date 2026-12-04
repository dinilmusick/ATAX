import React from 'react';
import { cn } from '../../utils/cn';

export type ButtonVariant =
  | 'default'
  | 'secondary'
  | 'accent'
  | 'primary'
  | 'softAccent'
  | 'ivory'
  | 'subtle'
  | 'info'
  | 'success'
  | 'warning'
  | 'teal'
  | 'danger'
  | 'ghost'
  | 'tab'
  | 'tile'
  | 'menuItem'
  | 'swatch';

export type ButtonSize =
  | 'chip'
  | 'xs'
  | 'sm'
  | 'md'
  | 'lg'
  | 'icon2xs'
  | 'iconXs'
  | 'iconSm'
  | 'icon'
  | 'iconLg'
  | 'tile'
  | 'menu'
  | 'none';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  active?: boolean;
  fullWidth?: boolean;
  themeSurface?: 'button' | 'tile' | false;
}

const BASE_BUTTON_CLASSES =
  'inline-flex items-center justify-center border font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--atax-theme-accent)] disabled:opacity-50 disabled:pointer-events-none cursor-pointer select-none';

const SIZE_CLASSES: Record<ButtonSize, string> = {
  chip: 'px-1.5 py-0.5 text-[9px] font-mono rounded-xs gap-1',
  xs: 'px-1.5 py-0.5 text-[10px] font-mono rounded-xs gap-1',
  sm: 'px-2.5 py-1.5 text-[11px] font-mono rounded-xs gap-1.5',
  md: 'px-3 py-1.5 text-xs rounded-sm gap-2',
  lg: 'px-4 py-2 text-xs font-semibold rounded-sm gap-2',
  icon2xs: 'w-5 h-5 p-0.5 rounded-xs',
  iconXs: 'w-6 h-6 p-0.5 rounded-xs',
  iconSm: 'w-7 h-7 p-1 rounded-xs',
  icon: 'w-8 h-8 p-1.5 rounded-sm',
  iconLg: 'w-10 h-10 p-2 rounded-sm',
  tile: 'w-full min-w-0 h-[112px] p-2.5 rounded-sm',
  menu: 'w-full px-3 py-2 text-left rounded-none gap-2.5 border-transparent justify-start',
  none: '',
};

const DEFAULT_SURFACE_BY_VARIANT: Partial<Record<ButtonVariant, 'button' | 'tile'>> = {
  default: 'button',
  secondary: 'button',
  accent: 'button',
  softAccent: 'button',
  ivory: 'button',
  tab: 'button',
  tile: 'tile',
};

export function resolveButtonVariantClasses(variant: ButtonVariant, active: boolean): string {
  switch (variant) {
    case 'accent':
      return active
        ? 'bg-[var(--atax-theme-accent)] text-[var(--atax-theme-text)] border-[var(--atax-theme-accent)]'
        : 'bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-text)] border-[var(--atax-theme-node-border)] hover:border-[var(--atax-theme-accent)] hover:text-[var(--atax-theme-text)]';
    case 'primary':
      return 'bg-[var(--atax-theme-accent)] text-[var(--atax-theme-node-text)] border-[var(--atax-theme-accent)] hover:brightness-110';
    case 'softAccent':
      return 'bg-[var(--atax-theme-accent-soft)] text-[var(--atax-theme-text)] border-[var(--atax-theme-accent)] hover:brightness-110';
    case 'secondary':
      return active
        ? 'bg-[var(--atax-theme-accent-soft)] text-[var(--atax-theme-text)] border-[var(--atax-theme-accent)]'
        : 'bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-text)] border-[var(--atax-theme-node-border)] hover:border-[var(--atax-theme-accent)]';
    case 'ivory':
      return active
        ? 'bg-[var(--atax-theme-text)] text-[var(--atax-theme-canvas)] border-[var(--atax-theme-text)]'
        : 'bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-text-muted)] border-[var(--atax-theme-node-border)] hover:bg-[var(--atax-theme-canvas-panel-strong)] hover:text-[var(--atax-theme-text)]';
    case 'subtle':
      return 'border-[#9DA594] bg-transparent hover:bg-[#E2E6DC] text-[#5D5046]';
    case 'info':
      return 'bg-[#0369A1] hover:bg-[#075985] border-transparent text-[#F0F9FF]';
    case 'success':
      return 'bg-[#059669] hover:bg-[#10B981] border-transparent text-[#051B14] font-bold';
    case 'warning':
      return 'bg-[#D97706] hover:bg-[#B45309] border-transparent text-white font-semibold';
    case 'teal':
      return 'bg-[#0F766E] hover:bg-[#115E59] border-transparent text-[#F7F3EC] font-semibold';
    case 'danger':
      return active
        ? 'bg-[#991B1B] hover:bg-[#DC2626] border-[#C83214] text-[var(--atax-theme-node-text)]'
        : 'border-[#5B2124] bg-[#2D1410] hover:bg-[#991B1B] text-[#FCA5A5] hover:text-[var(--atax-theme-node-text)]';
    case 'ghost':
      return active
        ? 'border-transparent bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-text)]'
        : 'border-transparent bg-transparent text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)] hover:bg-[var(--atax-theme-canvas-panel-strong)]';
    case 'tab':
      return active
        ? 'border-[var(--atax-theme-accent)] bg-[var(--atax-theme-accent-soft)] text-[var(--atax-theme-text)]'
        : 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-text)]';
    case 'tile':
      return active
        ? 'bg-[var(--atax-theme-canvas-panel-strong)] border-[var(--atax-theme-accent)] text-[var(--atax-theme-node-text)] shadow-[0_0_0_1px_var(--atax-theme-accent)] flex-col justify-between text-left overflow-hidden'
        : 'bg-[var(--atax-theme-canvas-panel)] border-[var(--atax-theme-node-border)] hover:border-[var(--atax-theme-accent)] hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] flex-col justify-between text-left overflow-hidden';
    case 'menuItem':
      return active
        ? 'border-transparent bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] justify-start text-left'
        : 'border-transparent bg-transparent hover:bg-[var(--atax-theme-canvas-panel-strong)] text-[var(--atax-theme-node-text)] justify-start text-left';
    case 'swatch':
      return active
        ? 'rounded-full border-[var(--atax-theme-node-text)] scale-125 ring-1 ring-[var(--atax-theme-node-text)]'
        : 'rounded-full border-white/30 hover:scale-110';
    case 'default':
    default:
      return active
        ? 'bg-[var(--atax-theme-accent)] text-[var(--atax-theme-text)] border-[var(--atax-theme-accent)]'
        : 'bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-text-muted)] border-[var(--atax-theme-node-border)] hover:bg-[var(--atax-theme-canvas-panel-strong)] hover:text-[var(--atax-theme-text)] hover:border-[var(--atax-theme-accent)]';
  }
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    type = 'button',
    variant = 'default',
    size = variant === 'tile' ? 'tile' : variant === 'menuItem' ? 'menu' : variant === 'swatch' ? 'none' : 'md',
    active = false,
    fullWidth = false,
    themeSurface,
    className,
    children,
    ...props
  },
  ref
) {
  const resolvedSurface =
    themeSurface === false
      ? undefined
      : themeSurface ?? DEFAULT_SURFACE_BY_VARIANT[variant];

  return (
    <button
      ref={ref}
      type={type}
      data-theme-surface={resolvedSurface}
      className={cn(
        BASE_BUTTON_CLASSES,
        SIZE_CLASSES[size],
        resolveButtonVariantClasses(variant, active),
        fullWidth && 'w-full',
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
});
