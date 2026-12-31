import React from 'react';
import { LAYER_ATTR, LAYER_KIND_ATTR, type UILayerKind } from '../../utils/uiLayerIsolation';

export interface LayerIsolationBoundaryProps extends React.HTMLAttributes<HTMLElement> {
  as?: 'div' | 'section' | 'aside' | 'article' | 'main';
  kind?: UILayerKind;
  /**
   * When true, React synthetic pointer/mouse/wheel/touch/click/contextmenu events
   * originating inside this boundary are stopped before bubbling to parent layers
   * in the same React tree.
   */
  isolateEvents?: boolean;
}

function chainStop<E extends { stopPropagation: () => void }>(
  handler: ((event: E) => void) | undefined,
  isolate: boolean,
): ((event: E) => void) | undefined {
  if (!isolate) return handler;
  return (event: E) => {
    handler?.(event);
    event.stopPropagation();
  };
}

/**
 * Architectural boundary separating stacked UI layers (canvases, overlays,
 * dialogs, and context menus). Prevents synthetic pointer, mouse, wheel, touch,
 * click, double-click, and context-menu events from leaking into underlying layers.
 */
export const LayerIsolationBoundary = React.forwardRef<HTMLElement, LayerIsolationBoundaryProps>(
  function LayerIsolationBoundary(
    {
      as = 'div',
      kind = 'overlay',
      isolateEvents = true,
      children,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onPointerOver,
      onPointerOut,
      onMouseDown,
      onMouseMove,
      onMouseUp,
      onMouseOver,
      onMouseOut,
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
    return (
      <Component
        ref={ref}
        {...{ [LAYER_ATTR]: 'true', [LAYER_KIND_ATTR]: kind }}
        onPointerDown={chainStop(onPointerDown, isolateEvents)}
        onPointerMove={chainStop(onPointerMove, isolateEvents)}
        onPointerUp={chainStop(onPointerUp, isolateEvents)}
        onPointerCancel={chainStop(onPointerCancel, isolateEvents)}
        onPointerOver={chainStop(onPointerOver, isolateEvents)}
        onPointerOut={chainStop(onPointerOut, isolateEvents)}
        onMouseDown={chainStop(onMouseDown, isolateEvents)}
        onMouseMove={chainStop(onMouseMove, isolateEvents)}
        onMouseUp={chainStop(onMouseUp, isolateEvents)}
        onMouseOver={chainStop(onMouseOver, isolateEvents)}
        onMouseOut={chainStop(onMouseOut, isolateEvents)}
        onClick={chainStop(onClick, isolateEvents)}
        onDoubleClick={chainStop(onDoubleClick, isolateEvents)}
        onContextMenu={chainStop(onContextMenu, isolateEvents)}
        onWheel={chainStop(onWheel, isolateEvents)}
        onTouchStart={chainStop(onTouchStart, isolateEvents)}
        onTouchMove={chainStop(onTouchMove, isolateEvents)}
        onTouchEnd={chainStop(onTouchEnd, isolateEvents)}
        {...rest}
      >
        {children}
      </Component>
    );
  },
);
