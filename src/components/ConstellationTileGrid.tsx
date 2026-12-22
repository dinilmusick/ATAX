import React, { useMemo, useState } from 'react';
import {
  ConstellationMenu,
  type ConstellationGroup,
  type ConstellationStar,
} from '@ultrst-armada/floks/ui/constellation';

export interface ConstellationTileProps {
  id: string;
  header?: React.ReactNode;
  body: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
  title?: string;
  ariaLabel?: string;
  selected?: boolean;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onDoubleClick?: () => void;
  dataAttributes?: Record<string, string>;
}

export function ConstellationTile({
  header,
  body,
  footer,
  className = '',
  title,
  dataAttributes,
}: ConstellationTileProps) {
  return (
    <div
      {...dataAttributes}
      className={`group relative box-border flex h-full w-full flex-col gap-1 overflow-hidden ${className}`}
      title={title}
    >
      {header !== undefined && (
        <div className="w-full min-w-0 flex shrink-0 items-center justify-between gap-2 overflow-hidden leading-tight">
          {header}
        </div>
      )}
      <div className="flex w-full min-w-0 flex-1 items-center justify-center overflow-hidden">
        <div className="h-full w-full min-w-0 overflow-hidden">{body}</div>
      </div>
      {footer !== undefined && (
        <div className="flex w-full min-w-0 shrink-0 items-center justify-between gap-2 overflow-hidden border-t border-[var(--atax-theme-node-border)] pt-1 leading-tight">
          {footer}
        </div>
      )}
    </div>
  );
}

interface ConstellationTileGridProps<T extends { id: string }> {
  items: T[];
  onReorder?: (reorderedIds: string[]) => void;
  renderTile: (item: T) => React.ReactNode;
  trailingSlot?: React.ReactNode;
  gridClassName?: string;
  role?: string;
  ariaLabel?: string;
  selectedItemId?: string | null;
  constellationForItem?: (item: T) => { id: string; label: string; description?: string };
}

/** ATAX adapter retaining the existing tile renderers and actions on Floks stars. */
export function ConstellationTileGrid<T extends { id: string }>({
  items,
  onReorder,
  renderTile,
  trailingSlot,
  gridClassName = 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 2xl:grid-cols-6 gap-2.5 p-4',
  role = 'group',
  ariaLabel = 'Constellation menu',
  selectedItemId = null,
  constellationForItem,
}: ConstellationTileGridProps<T>) {
  const [localSelectedId, setLocalSelectedId] = useState<string | null>(null);

  // Render each legacy tile once so content and callbacks share the same props.
  const tiles = useMemo(() => items.map((item) => {
    const rendered = renderTile(item);
    const props: ConstellationTileProps = React.isValidElement<ConstellationTileProps>(rendered)
      ? rendered.props
      : { id: item.id, body: rendered };
    return { item, props };
  }), [items, renderTile]);

  const tilePropsById = useMemo(
    () => new Map(tiles.map(({ item, props }) => [item.id, props])),
    [tiles],
  );

  const constellations = useMemo<ConstellationGroup[]>(() => {
    const groups = new Map<string, ConstellationGroup>();
    for (const { item, props } of tiles) {
      const descriptor = constellationForItem?.(item) ?? { id: 'atax-items', label: ariaLabel };
      let group = groups.get(descriptor.id);
      if (!group) {
        group = {
          id: descriptor.id,
          label: descriptor.label,
          description: descriptor.description,
          stars: [],
        };
        groups.set(descriptor.id, group);
      }
      group.stars.push({
        id: item.id,
        label: props.title || props.ariaLabel || item.id,
        description: props.ariaLabel && props.ariaLabel !== props.title ? props.ariaLabel : undefined,
      });
    }
    return [...groups.values()];
  }, [tiles, constellationForItem, ariaLabel]);

  const selectedStarId =
    selectedItemId ??
    tiles.find(({ props }) => props.selected)?.item.id ??
    localSelectedId;

  return (
    <div className={gridClassName} role={role} aria-label={ariaLabel}>
      <ConstellationMenu
        title={ariaLabel}
        className="col-span-full w-full"
        constellations={constellations}
        selectedStarId={selectedStarId}
        onSelect={() => undefined}
        onSelectEvent={(star, _group, event) => {
          setLocalSelectedId(star.id);
          tilePropsById.get(star.id)?.onClick?.(event);
        }}
        onDoubleClick={(star, _group, event) => {
          // Embedded tile actions are separate controls, not item-open gestures.
          const interactive = (event.target as HTMLElement).closest('[role="button"], button, a, input, select, textarea');
          if (interactive && interactive !== event.currentTarget) return;
          tilePropsById.get(star.id)?.onDoubleClick?.();
        }}
        onReorder={onReorder}
        renderStar={(star) => {
          const props = tilePropsById.get(star.id);
          return props ? <ConstellationTile {...props} /> : star.label;
        }}
      />
      {trailingSlot}
    </div>
  );
}
