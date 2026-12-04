import React, { useMemo } from 'react';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

export interface SortableTileProps {
  id: string;
  header?: React.ReactNode;
  body: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
  title?: string;
  ariaLabel?: string;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onDoubleClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  dataAttributes?: Record<string, string>;
}

export function SortableTile({
  id,
  header,
  body,
  footer,
  className = '',
  title,
  ariaLabel,
  onClick,
  onDoubleClick,
  dataAttributes,
}: SortableTileProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <button
      ref={setNodeRef}
      style={style}
      type="button"
      data-theme-surface="tile"
      title={title}
      aria-label={ariaLabel}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      {...dataAttributes}
      {...attributes}
      {...listeners}
      className={`group relative w-full min-w-0 h-[112px] p-2.5 overflow-hidden box-border rounded-sm border text-left flex flex-col justify-between gap-1 select-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--atax-theme-accent)] ${
        isDragging ? 'z-30 opacity-85 shadow-xl cursor-grabbing' : 'cursor-pointer'
      } ${className}`}
    >
      {header !== undefined && (
        <div className="w-full min-w-0 flex items-center justify-between gap-2 shrink-0 overflow-hidden leading-tight">
          {header}
        </div>
      )}

      <div className="w-full min-w-0 flex-1 overflow-hidden flex items-center justify-center">
        <div className="w-full h-full min-w-0 overflow-hidden">{body}</div>
      </div>

      {footer !== undefined && (
        <div className="w-full min-w-0 flex items-center justify-between gap-2 shrink-0 overflow-hidden leading-tight pt-1 border-t border-[var(--atax-theme-node-border)]">
          {footer}
        </div>
      )}
    </button>
  );
}

interface DndTileGridProps<T extends { id: string }> {
  items: T[];
  onReorder?: (reorderedIds: string[]) => void;
  renderTile: (item: T) => React.ReactNode;
  trailingSlot?: React.ReactNode;
  gridClassName?: string;
  role?: string;
  ariaLabel?: string;
}

export function DndTileGrid<T extends { id: string }>({
  items,
  onReorder,
  renderTile,
  trailingSlot,
  gridClassName = 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 2xl:grid-cols-6 gap-2.5 p-4',
  role = 'grid',
  ariaLabel = 'Sortable tile grid',
}: DndTileGridProps<T>) {
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    })
  );

  const itemIds = useMemo(() => items.map((item) => item.id), [items]);

  const handleDragEnd = (event: DragEndEvent) => {
    if (!onReorder) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = itemIds.indexOf(String(active.id));
    const newIndex = itemIds.indexOf(String(over.id));
    if (oldIndex < 0 || newIndex < 0) return;
    onReorder(arrayMove(itemIds, oldIndex, newIndex));
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={itemIds} strategy={rectSortingStrategy}>
        <div className={gridClassName} role={role} aria-label={ariaLabel}>
          {items.map((item) => renderTile(item))}
          {trailingSlot}
        </div>
      </SortableContext>
    </DndContext>
  );
}
