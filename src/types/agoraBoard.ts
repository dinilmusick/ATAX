export type AgoraWorkspaceViewMode = 'chat' | 'collaborate';

export type BoardShapeKind =
  | 'rect'
  | 'round-rect'
  | 'ellipse'
  | 'diamond'
  | 'triangle'
  | 'cylinder'
  | 'hexagon'
  | 'cloud'
  | 'parallelogram'
  | 'star';

export type BoardTool =
  | 'select'
  | 'hand'
  | 'draw'
  | 'highlighter'
  | 'eraser'
  | 'shape'
  | 'arrow'
  | 'line'
  | 'text'
  | 'sticky'
  | 'frame'
  | 'browser';

export type BoardStrokeStyle = 'solid' | 'dashed' | 'dotted';
export type BoardFillStyle = 'none' | 'translucent' | 'solid' | 'hachure';
export type BoardArrowRouting = 'curved' | 'straight' | 'elbow';
export type BoardArrowHead = 'none' | 'arrow' | 'triangle' | 'dot' | 'diamond';
export type BoardAnchorSide = 'top' | 'right' | 'bottom' | 'left' | 'center';
export type BoardTextAlign = 'left' | 'center' | 'right';

export interface BoardPoint {
  x: number;
  y: number;
}

export interface BoardBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BoardViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface BoardElementStyle {
  stroke: string;
  fill: string;
  fillStyle: BoardFillStyle;
  strokeWidth: number;
  strokeStyle: BoardStrokeStyle;
  opacity: number;
  fontSize: number;
  textAlign: BoardTextAlign;
}

export interface BoardArrowBinding {
  elementId: string;
  anchor: BoardAnchorSide;
}

interface BoardElementBase {
  id: string;
  name?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  zIndex: number;
  locked?: boolean;
  style: BoardElementStyle;
  metadata?: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface BoardShapeElement extends BoardElementBase {
  kind: 'shape';
  shape: BoardShapeKind;
  text: string;
}

export interface BoardStickyElement extends BoardElementBase {
  kind: 'sticky';
  text: string;
  colorTone: string;
}

export interface BoardTextElement extends BoardElementBase {
  kind: 'text';
  text: string;
}

export interface BoardFrameElement extends BoardElementBase {
  kind: 'frame';
  title: string;
}

export interface BoardArrowElement extends BoardElementBase {
  kind: 'arrow' | 'line';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  label?: string;
  routing: BoardArrowRouting;
  startHead: BoardArrowHead;
  endHead: BoardArrowHead;
  startBinding?: BoardArrowBinding | null;
  endBinding?: BoardArrowBinding | null;
}

export interface BoardStrokeElement extends BoardElementBase {
  kind: 'stroke';
  points: BoardPoint[];
  highlighter?: boolean;
}

export interface BoardBrowserElement extends BoardElementBase {
  kind: 'browser';
  title: string;
  url: string;
  sessionId?: string | null;
  minimized?: boolean;
}

export type BoardElement =
  | BoardShapeElement
  | BoardStickyElement
  | BoardTextElement
  | BoardFrameElement
  | BoardArrowElement
  | BoardStrokeElement
  | BoardBrowserElement;

export interface AgoraBoardRecord {
  id: string;
  channelId: string;
  name: string;
  description?: string;
  elements: BoardElement[];
  viewport: BoardViewport;
  gridVisible: boolean;
  snapToGrid: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface BoardElementReference {
  id: string;
  boardId: string;
  boardName: string;
  elementId: string;
  elementKind: BoardElement['kind'];
  shape?: BoardShapeKind;
  handle: string;
  title: string;
  text?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  url?: string;
  color?: string;
  connectedTo?: string[];
  connectedFrom?: string[];
}

export type BoardOpAction =
  | 'create'
  | 'update'
  | 'delete'
  | 'connect'
  | 'create_flowchart'
  | 'create_map'
  | 'clear';

export interface BoardFlowchartNodeSpec {
  id: string;
  label: string;
  shape?: BoardShapeKind | 'sticky' | 'frame' | 'browser';
  url?: string;
  color?: string;
  fill?: string;
  column?: number;
  row?: number;
  layer?: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

export interface BoardFlowchartEdgeSpec {
  from: string;
  to: string;
  label?: string;
  routing?: BoardArrowRouting;
  dashed?: boolean;
}

export interface BoardElementPatch {
  id?: string;
  kind?: BoardElement['kind'];
  name?: string;
  shape?: BoardShapeKind;
  text?: string;
  title?: string;
  label?: string;
  url?: string;
  colorTone?: string;
  minimized?: boolean;
  locked?: boolean;
  x?: number;
  y?: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  width?: number;
  height?: number;
  rotation?: number;
  zIndex?: number;
  routing?: BoardArrowRouting;
  startHead?: BoardArrowHead;
  endHead?: BoardArrowHead;
  startBinding?: BoardArrowBinding | null;
  endBinding?: BoardArrowBinding | null;
  points?: BoardPoint[];
  highlighter?: boolean;
  style?: Partial<BoardElementStyle>;
  metadata?: Record<string, unknown>;
}

export interface BoardOp {
  op: BoardOpAction;
  id?: string;
  element?: BoardElementPatch;
  patch?: BoardElementPatch;
  from?: string;
  to?: string;
  label?: string;
  routing?: BoardArrowRouting;
  title?: string;
  direction?: 'TB' | 'LR';
  nodes?: BoardFlowchartNodeSpec[];
  edges?: BoardFlowchartEdgeSpec[];
  originX?: number;
  originY?: number;
}

export interface BoardOpsPayload {
  summary?: string;
  boardName?: string;
  ops: BoardOp[];
}

export interface BoardHistoryState {
  past: BoardElement[][];
  present: BoardElement[];
  future: BoardElement[][];
}

export interface MiniChatWidgetState {
  x: number;
  y: number;
  size: 'minimized' | 'compact' | 'medium' | 'large';
}

export type BoardBlueprintId = 'architecture' | 'agent-flow' | 'mind-map' | 'sprint-board';

export const BOARD_ELEMENT_DND_MIME = 'application/x-atax-board-elements';
