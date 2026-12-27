import React from 'react';
import type {
  BoardArrowHead,
  BoardElementStyle,
  BoardShapeKind,
  BoardStrokeStyle,
} from '../../../types/agoraBoard';

export function strokeDashArray(style: BoardStrokeStyle, strokeWidth: number): string | undefined {
  if (style === 'dashed') return `${Math.max(6, strokeWidth * 3.5)} ${Math.max(5, strokeWidth * 2.5)}`;
  if (style === 'dotted') return `${Math.max(1.5, strokeWidth)} ${Math.max(5, strokeWidth * 2.8)}`;
  return undefined;
}

export function resolveShapeFill(style: BoardElementStyle, elementId: string): string {
  if (style.fillStyle === 'none' || !style.fill || style.fill === 'transparent') return 'none';
  if (style.fillStyle === 'hachure') return `url(#hatch-${elementId})`;
  return style.fill;
}

export function ShapeSvgGeometry({
  elementId,
  shape,
  width,
  height,
  style,
}: {
  elementId: string;
  shape: BoardShapeKind;
  width: number;
  height: number;
  style: BoardElementStyle;
}) {
  const sw = Math.max(1, style.strokeWidth || 2);
  const pad = sw / 2 + 1;
  const x = pad;
  const y = pad;
  const w = Math.max(4, width - pad * 2);
  const h = Math.max(4, height - pad * 2);
  const dash = strokeDashArray(style.strokeStyle, sw);
  const fill = resolveShapeFill(style, elementId);
  const stroke = style.stroke || '#E2E8F0';
  const strokeProps = {
    fill,
    stroke,
    strokeWidth: sw,
    strokeDasharray: dash,
    strokeLinejoin: 'round' as const,
    strokeLinecap: 'round' as const,
  };

  const renderShape = () => {
    switch (shape) {
      case 'rect':
        return <rect x={x} y={y} width={w} height={h} rx={3} {...strokeProps} />;
      case 'round-rect':
        return <rect x={x} y={y} width={w} height={h} rx={Math.min(18, Math.min(w, h) * 0.24)} {...strokeProps} />;
      case 'ellipse':
        return <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} {...strokeProps} />;
      case 'diamond': {
        const pts = `${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}`;
        return <polygon points={pts} {...strokeProps} />;
      }
      case 'triangle': {
        const pts = `${x + w / 2},${y} ${x + w},${y + h} ${x},${y + h}`;
        return <polygon points={pts} {...strokeProps} />;
      }
      case 'parallelogram': {
        const skew = Math.min(28, w * 0.16);
        const pts = `${x + skew},${y} ${x + w},${y} ${x + w - skew},${y + h} ${x},${y + h}`;
        return <polygon points={pts} {...strokeProps} />;
      }
      case 'hexagon': {
        const inset = Math.min(30, w * 0.2);
        const pts = `${x + inset},${y} ${x + w - inset},${y} ${x + w},${y + h / 2} ${x + w - inset},${y + h} ${x + inset},${y + h} ${x},${y + h / 2}`;
        return <polygon points={pts} {...strokeProps} />;
      }
      case 'cylinder': {
        const ry = Math.min(16, Math.max(8, h * 0.16));
        const bodyPath = [
          `M ${x} ${y + ry}`,
          `A ${w / 2} ${ry} 0 0 1 ${x + w} ${y + ry}`,
          `L ${x + w} ${y + h - ry}`,
          `A ${w / 2} ${ry} 0 0 1 ${x} ${y + h - ry}`,
          'Z',
        ].join(' ');
        return (
          <g>
            <path d={bodyPath} {...strokeProps} />
            <ellipse
              cx={x + w / 2}
              cy={y + ry}
              rx={w / 2}
              ry={ry}
              fill="none"
              stroke={stroke}
              strokeWidth={sw}
              strokeDasharray={dash}
            />
          </g>
        );
      }
      case 'cloud': {
        const d = [
          `M ${x + w * 0.24} ${y + h * 0.78}`,
          `C ${x + w * 0.04} ${y + h * 0.78}, ${x + w * 0.02} ${y + h * 0.44}, ${x + w * 0.2} ${y + h * 0.4}`,
          `C ${x + w * 0.22} ${y + h * 0.14}, ${x + w * 0.48} ${y + h * 0.08}, ${x + w * 0.56} ${y + h * 0.25}`,
          `C ${x + w * 0.7} ${y + h * 0.1}, ${x + w * 0.92} ${y + h * 0.24}, ${x + w * 0.86} ${y + h * 0.45}`,
          `C ${x + w * 1.0} ${y + h * 0.5}, ${x + w * 0.97} ${y + h * 0.78}, ${x + w * 0.78} ${y + h * 0.78}`,
          'Z',
        ].join(' ');
        return <path d={d} {...strokeProps} />;
      }
      case 'star': {
        const cx = x + w / 2;
        const cy = y + h / 2;
        const outerRx = w / 2;
        const outerRy = h / 2;
        const innerRx = outerRx * 0.44;
        const innerRy = outerRy * 0.44;
        const coords: string[] = [];
        for (let i = 0; i < 10; i += 1) {
          const angle = -Math.PI / 2 + (i * Math.PI) / 5;
          const rx = i % 2 === 0 ? outerRx : innerRx;
          const ry = i % 2 === 0 ? outerRy : innerRy;
          coords.push(`${(cx + Math.cos(angle) * rx).toFixed(1)},${(cy + Math.sin(angle) * ry).toFixed(1)}`);
        }
        return <polygon points={coords.join(' ')} {...strokeProps} />;
      }
    }
  };

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="pointer-events-none block overflow-visible"
      style={{ opacity: style.opacity ?? 1 }}
      aria-hidden="true"
    >
      {style.fillStyle === 'hachure' && (
        <defs>
          <pattern
            id={`hatch-${elementId}`}
            width="8"
            height="8"
            patternTransform="rotate(45 0 0)"
            patternUnits="userSpaceOnUse"
          >
            <line
              x1="0"
              y1="0"
              x2="0"
              y2="8"
              stroke={style.stroke || '#CBD5E1'}
              strokeOpacity="0.32"
              strokeWidth="1.4"
            />
          </pattern>
        </defs>
      )}
      {renderShape()}
    </svg>
  );
}

export function ArrowHeadMarkers({ idPrefix, color }: { idPrefix: string; color: string }) {
  return (
    <>
      <marker
        id={`${idPrefix}-arrow`}
        viewBox="0 0 12 12"
        refX="10.5"
        refY="6"
        markerWidth="7"
        markerHeight="7"
        orient="auto-start-reverse"
      >
        <path d="M 1.5 1.5 L 10.5 6 L 1.5 10.5" fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </marker>
      <marker
        id={`${idPrefix}-triangle`}
        viewBox="0 0 12 12"
        refX="10"
        refY="6"
        markerWidth="7"
        markerHeight="7"
        orient="auto-start-reverse"
      >
        <path d="M 1 1.5 L 10.5 6 L 1 10.5 Z" fill={color} />
      </marker>
      <marker
        id={`${idPrefix}-dot`}
        viewBox="0 0 10 10"
        refX="5"
        refY="5"
        markerWidth="5.5"
        markerHeight="5.5"
        orient="auto"
      >
        <circle cx="5" cy="5" r="3.5" fill={color} />
      </marker>
      <marker
        id={`${idPrefix}-diamond`}
        viewBox="0 0 12 12"
        refX="6"
        refY="6"
        markerWidth="7"
        markerHeight="7"
        orient="auto"
      >
        <polygon points="6,1 11,6 6,11 1,6" fill={color} />
      </marker>
    </>
  );
}

export function resolveMarkerUrl(idPrefix: string, head: BoardArrowHead): string | undefined {
  if (!head || head === 'none') return undefined;
  return `url(#${idPrefix}-${head})`;
}

export const SHAPE_CATALOG: ReadonlyArray<{ kind: BoardShapeKind; label: string }> = [
  { kind: 'round-rect', label: 'Rounded Box' },
  { kind: 'rect', label: 'Rectangle' },
  { kind: 'ellipse', label: 'Ellipse' },
  { kind: 'diamond', label: 'Decision' },
  { kind: 'triangle', label: 'Triangle' },
  { kind: 'cylinder', label: 'Database' },
  { kind: 'hexagon', label: 'Service' },
  { kind: 'parallelogram', label: 'Input / Output' },
  { kind: 'cloud', label: 'Cloud' },
  { kind: 'star', label: 'Milestone' },
];
