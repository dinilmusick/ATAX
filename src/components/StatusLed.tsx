import React from 'react';
import { getStatusLedMeta } from '../utils/statusLed';

interface StatusLedProps {
  status?: string | null;
  leaseState?: string | null;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  testId?: string;
}

const SIZE_CLASSES: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'w-2 h-2',
  md: 'w-2.5 h-2.5',
  lg: 'w-3 h-3',
};

export function StatusLed({
  status,
  leaseState,
  size = 'md',
  className = '',
  testId = 'status-led',
}: StatusLedProps) {
  const meta = getStatusLedMeta(status, leaseState);
  return (
    <span
      role="status"
      data-testid={testId}
      data-status={meta.label}
      aria-label={`Status: ${meta.label}`}
      title={meta.label}
      className={`inline-block rounded-full shrink-0 border border-black/25 ${SIZE_CLASSES[size]} ${
        meta.pulse ? 'animate-pulse' : ''
      } ${className}`}
      style={{
        backgroundColor: meta.color,
        boxShadow: `0 0 8px ${meta.glowColor}`,
      }}
    />
  );
}
