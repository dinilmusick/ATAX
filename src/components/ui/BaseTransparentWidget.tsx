import React from 'react';
import { resolveMonochromeStickyTint } from '../../utils/masterCanvas';
import { LAYER_ATTR, LAYER_KIND_ATTR } from '../../utils/uiLayerIsolation';
import { MasterStickyMarkdown } from '../MasterStickyMarkdown';

export type TransparentWidgetVariant =
  | 'seamless'
  | 'sticky'
  | 'overlay'
  | 'chat'
  | 'node'
  | 'notice';

/**
 * Shared base class for all transparent floating widgets across the main
 * ATAX clock face, notifications, mini node graph, Agora Plan canvas,
 * Agora mini chat widget, and constellation detail overlays.
 */
export const BASE_TRANSPARENT_WIDGET_CLASS =
  'atax-transparent-widget bg-transparent text-white/90 transition-[background-color,box-shadow,transform,opacity] duration-200';

export const STICKY_NOTE_FOLD_CLIP_PATH =
  'polygon(0 0, calc(100% - 14px) 0, 100% 14px, 100% 100%, 0 100%)';

export const STICKY_NOTE_FOLD_GRADIENT =
  'linear-gradient(225deg, rgba(255,255,255,0.06) 50%, rgba(255,255,255,0.2) 50%)';

const VARIANT_CLASSES: Record<TransparentWidgetVariant, string> = {
  seamless: 'border-0 shadow-none backdrop-blur-none',
  sticky: 'border-0 rounded-none backdrop-blur-[3px] transition-opacity focus:outline-none',
  overlay: 'border-0 rounded-[3px] backdrop-blur-[12px] shadow-[0_18px_48px_rgba(0,0,0,0.42)]',
  chat: 'border-0 shadow-none backdrop-blur-none',
  node: 'border-0 rounded-[2px] backdrop-blur-[3px]',
  notice: 'border-0 rounded-[2px] backdrop-blur-[3px]',
};

const VARIANT_DEFAULT_STYLE: Record<TransparentWidgetVariant, React.CSSProperties> = {
  seamless: {
    backgroundColor: 'transparent',
  },
  sticky: {
    clipPath: STICKY_NOTE_FOLD_CLIP_PATH,
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    color: 'rgba(241, 245, 249, 0.9)',
  },
  overlay: {
    backgroundColor: 'rgba(6, 12, 26, 0.36)',
    outline: '1px solid rgba(255, 255, 255, 0.08)',
    boxShadow: '0 14px 40px rgba(0, 0, 0, 0.32)',
  },
  chat: {
    backgroundColor: 'transparent',
  },
  node: {
    backgroundColor: 'rgba(255, 255, 255, 0.03)',
    outline: '1px solid rgba(255, 255, 255, 0.08)',
  },
  notice: {
    backgroundColor: 'rgba(255, 255, 255, 0.03)',
    outline: '1px solid rgba(255, 255, 255, 0.07)',
  },
};

export interface BaseTransparentWidgetProps extends React.HTMLAttributes<HTMLElement> {
  as?: 'div' | 'section' | 'aside' | 'article' | 'header' | 'button' | 'form';
  variant?: TransparentWidgetVariant;
  selected?: boolean;
}

function chainStop<E extends { stopPropagation: () => void }>(
  handler: ((event: E) => void) | undefined,
  shouldIsolate: boolean,
): ((event: E) => void) | undefined {
  if (!shouldIsolate) return handler;
  return (event: E) => {
    handler?.(event);
    event.stopPropagation();
  };
}

export const BaseTransparentWidget = React.forwardRef<HTMLElement, BaseTransparentWidgetProps>(
  function BaseTransparentWidget(
    {
      as = 'div',
      variant = 'seamless',
      selected = false,
      className = '',
      style,
      children,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onMouseDown,
      onMouseMove,
      onMouseUp,
      onClick,
      onDoubleClick,
      onContextMenu,
      onWheel,
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      ...rest
    },
    ref,
  ) {
    const Component = as as React.ElementType;
    const isLayerBoundary = variant === 'overlay' || rest.role === 'dialog';
    const layerKind = rest.role === 'dialog' ? 'dialog' : 'overlay';
    const selectedStyle: React.CSSProperties | undefined = selected
      ? {
          outline:
            variant === 'sticky'
              ? '1px solid rgba(255, 255, 255, 0.5)'
              : '1px solid rgba(255, 255, 255, 0.34)',
        }
      : undefined;

    return (
      <Component
        ref={ref}
        data-base-transparent-widget="true"
        data-transparent-variant={variant}
        {...(isLayerBoundary
          ? { [LAYER_ATTR]: 'true', [LAYER_KIND_ATTR]: layerKind }
          : {})}
        className={`${BASE_TRANSPARENT_WIDGET_CLASS} ${VARIANT_CLASSES[variant]} ${className}`.trim()}
        style={{
          ...VARIANT_DEFAULT_STYLE[variant],
          ...selectedStyle,
          ...style,
        }}
        onPointerDown={chainStop(onPointerDown, isLayerBoundary)}
        onPointerMove={chainStop(onPointerMove, isLayerBoundary)}
        onPointerUp={chainStop(onPointerUp, isLayerBoundary)}
        onPointerCancel={chainStop(onPointerCancel, isLayerBoundary)}
        onMouseDown={chainStop(onMouseDown, isLayerBoundary)}
        onMouseMove={chainStop(onMouseMove, isLayerBoundary)}
        onMouseUp={chainStop(onMouseUp, isLayerBoundary)}
        onClick={chainStop(onClick, isLayerBoundary)}
        onDoubleClick={chainStop(onDoubleClick, isLayerBoundary)}
        onContextMenu={chainStop(onContextMenu, isLayerBoundary)}
        onWheel={chainStop(onWheel, isLayerBoundary)}
        onTouchStart={chainStop(onTouchStart, isLayerBoundary)}
        onTouchMove={chainStop(onTouchMove, isLayerBoundary)}
        onTouchEnd={chainStop(onTouchEnd, isLayerBoundary)}
        {...rest}
      >
        {children}
      </Component>
    );
  },
);

export function getMasterStickyNoteStyle(
  color?: string | null,
  selected = false,
): React.CSSProperties {
  const bg = resolveMonochromeStickyTint(color || undefined);
  return {
    backgroundColor: bg,
    color: 'rgba(241, 245, 249, 0.9)',
    clipPath: STICKY_NOTE_FOLD_CLIP_PATH,
    outline: selected
      ? '1px solid rgba(255, 255, 255, 0.5)'
      : '1px solid rgba(255, 255, 255, 0.12)',
  };
}

export interface BaseTransparentStickyNoteProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, 'color'> {
  color?: string | null;
  selected?: boolean;
  editing?: boolean;
  markdown?: string;
  placeholder?: string;
  onChangeMarkdown?: (value: string) => void;
  onBlurEdit?: () => void;
  renderFold?: boolean;
}

export const BaseTransparentStickyNote = React.forwardRef<
  HTMLDivElement,
  BaseTransparentStickyNoteProps
>(function BaseTransparentStickyNote(
  {
    color,
    selected = false,
    editing = false,
    markdown,
    placeholder = '# Title\nWrite Markdown…',
    onChangeMarkdown,
    onBlurEdit,
    renderFold = true,
    className = '',
    style,
    children,
    ...rest
  },
  ref,
) {
  const showBuiltInBody = markdown !== undefined;

  return (
    <BaseTransparentWidget
      ref={ref}
      variant="sticky"
      selected={selected}
      data-master-note="true"
      className={`group flex flex-col select-none ${className}`.trim()}
      style={{
        ...getMasterStickyNoteStyle(color, selected),
        ...style,
      }}
      {...rest}
    >
      {renderFold && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0 right-0 w-[14px] h-[14px]"
          style={{
            background: STICKY_NOTE_FOLD_GRADIENT,
          }}
        />
      )}
      {showBuiltInBody ? (
        <>
          {editing ? (
            <textarea
              autoFocus
              data-allow-scroll="true"
              aria-label="Sticky note markdown editor"
              value={markdown}
              onChange={(e) => onChangeMarkdown?.(e.target.value)}
              onBlur={() => onBlurEdit?.()}
              placeholder={placeholder}
              className="flex-1 w-full resize-none bg-transparent px-3 py-2.5 pr-4 font-sans text-[12px] leading-snug text-white/90 placeholder:text-white/35 focus:outline-none"
            />
          ) : (
            <div data-allow-scroll="true" className="flex-1 overflow-y-auto px-3 py-2.5 pr-4">
              {markdown.trim() ? (
                <MasterStickyMarkdown markdown={markdown} />
              ) : (
                <span className="text-[12px] text-white/35">{placeholder}</span>
              )}
            </div>
          )}
          {children}
        </>
      ) : (
        children
      )}
    </BaseTransparentWidget>
  );
});
