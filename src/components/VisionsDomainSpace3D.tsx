import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  Crosshair,
  FolderKanban,
  Layers,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Tag,
  Wand2,
  X,
} from 'lucide-react';
import { useATAXTheme } from '../theme/ATAXTheme';
import {
  DEFAULT_VISION_SIMILARITY_WEIGHTS,
  DOMAIN_SPACE_PROJECTION_VERSION,
  DOMAIN_SPACE_WORLD_RADIUS,
  SpatialGrid3D,
  canonicalizeDomainTag,
  computeAutoVisionGroups,
  computeVisionSimilarity,
  projectDomainTagsTo3D,
  resolveVisionTagEntries,
  searchDomainSpace,
  suggestCapabilitiesForVision,
} from '../utils/domainSpace';
import type {
  AttachedCapabilityItem,
  CapabilityRecord,
  CapabilitySuggestionItem,
  DomainCoordinate3D,
  DomainSpaceSearchHit,
  GroupingBoxItem,
  VisionGoalTaskEdge,
  VisionGraphNodeData,
  VisionSimilarityBreakdown,
  VisionSimilarityWeights,
} from '../types/substrate';

interface VisionsDomainSpace3DProps {
  visions: VisionGraphNodeData[];
  edges: VisionGoalTaskEdge[];
  groupBoxes: GroupingBoxItem[];
  capabilities: CapabilityRecord[];
  attachedCapabilities: AttachedCapabilityItem[];
  selectedVisionId: string | null;
  onSelectVision: (visionId: string | null) => void;
  onDrillDownVision: (vision: VisionGraphNodeData) => void;
  onPersistAutoGroups: (nextGroupBoxes: GroupingBoxItem[]) => Promise<void> | void;
  onAttachCapability?: (vision: VisionGraphNodeData, suggestion: CapabilitySuggestionItem) => Promise<void> | void;
  onUpdateVisionTags?: (visionId: string, tags: string[]) => Promise<void> | void;
}

interface ProjectedNode {
  vision: VisionGraphNodeData;
  coord: DomainCoordinate3D;
  screenX: number;
  screenY: number;
  depth: number;
  radiusPx: number;
  visible: boolean;
  lod: 0 | 1 | 2;
  colorHex: string;
}

interface CameraState {
  yaw: number;
  pitch: number;
  distance: number;
  targetX: number;
  targetY: number;
  targetZ: number;
}

const DEFAULT_CAMERA: CameraState = {
  yaw: 0.65,
  pitch: 0.36,
  distance: 980,
  targetX: 0,
  targetY: 0,
  targetZ: 0,
};

function hexToRgbNormalized(hex: string): [number, number, number] {
  const clean = (hex || '#10B981').replace('#', '').trim();
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  if (!Number.isFinite(num)) return [0.06, 0.72, 0.5];
  return [((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255];
}

function createMat4Perspective(fovRad: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1.0 / Math.tan(fovRad / 2);
  const nf = 1 / (near - far);
  const out = new Float32Array(16);
  out[0] = f / Math.max(0.01, aspect);
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

function createMat4LookAt(
  eye: [number, number, number],
  center: [number, number, number],
  up: [number, number, number],
): Float32Array {
  let zx = eye[0] - center[0];
  let zy = eye[1] - center[1];
  let zz = eye[2] - center[2];
  let len = Math.hypot(zx, zy, zz) || 1;
  zx /= len;
  zy /= len;
  zz /= len;

  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz) || 1;
  xx /= len;
  xy /= len;
  xz /= len;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  const out = new Float32Array(16);
  out[0] = xx;
  out[1] = yx;
  out[2] = zx;
  out[3] = 0;
  out[4] = xy;
  out[5] = yy;
  out[6] = zy;
  out[7] = 0;
  out[8] = xz;
  out[9] = yz;
  out[10] = zz;
  out[11] = 0;
  out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  out[15] = 1;
  return out;
}

function multiplyMat4(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      out[col * 4 + row] =
        a[0 * 4 + row] * b[col * 4 + 0] +
        a[1 * 4 + row] * b[col * 4 + 1] +
        a[2 * 4 + row] * b[col * 4 + 2] +
        a[3 * 4 + row] * b[col * 4 + 3];
    }
  }
  return out;
}

function projectPoint(
  mvp: Float32Array,
  x: number,
  y: number,
  z: number,
  width: number,
  height: number,
): { sx: number; sy: number; ndcZ: number; w: number; inFrustum: boolean } {
  const cx = mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12];
  const cy = mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13];
  const cz = mvp[2] * x + mvp[6] * y + mvp[10] * z + mvp[14];
  const cw = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
  if (cw <= 0.001) {
    return { sx: -9999, sy: -9999, ndcZ: 2, w: cw, inFrustum: false };
  }
  const ndcX = cx / cw;
  const ndcY = cy / cw;
  const ndcZ = cz / cw;
  const inFrustum = ndcX >= -1.15 && ndcX <= 1.15 && ndcY >= -1.15 && ndcY <= 1.15 && ndcZ >= -1 && ndcZ <= 1;
  return {
    sx: (ndcX * 0.5 + 0.5) * width,
    sy: (1 - (ndcY * 0.5 + 0.5)) * height,
    ndcZ,
    w: cw,
    inFrustum,
  };
}

const NODE_VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aQuad;
layout(location = 1) in vec3 aCenter;
layout(location = 2) in float aRadius;
layout(location = 3) in vec4 aColor;
layout(location = 4) in float aHighlight;

uniform mat4 uViewProj;
uniform vec2 uViewport;

out vec2 vUv;
out vec4 vColor;
out float vHighlight;

void main() {
  vec4 clip = uViewProj * vec4(aCenter, 1.0);
  float pixelScale = clamp((aRadius * 480.0) / max(clip.w, 1.0), 5.0, 44.0);
  vec2 offsetNdc = (aQuad * pixelScale * 2.0) / max(uViewport, vec2(1.0));
  gl_Position = clip + vec4(offsetNdc * clip.w, 0.0, 0.0);
  vUv = aQuad;
  vColor = aColor;
  vHighlight = aHighlight;
}
`;

const NODE_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
in vec4 vColor;
in float vHighlight;
out vec4 outColor;

void main() {
  float r = length(vUv);
  if (r > 1.0) discard;
  float core = smoothstep(0.76, 0.12, r);
  float rim = smoothstep(0.95, 0.62, r) - smoothstep(0.62, 0.42, r);
  vec2 lightDir = normalize(vec2(-0.4, 0.55));
  float spec = pow(max(dot(normalize(vec3(vUv, sqrt(max(0.0, 1.0 - r * r)))), normalize(vec3(lightDir, 0.72))), 0.0), 12.0) * 0.45;
  vec3 col = vColor.rgb * (0.45 + 0.55 * core) + vec3(spec) + vec3(0.35, 0.82, 1.0) * rim * (0.35 + vHighlight * 0.85);
  float alpha = smoothstep(1.0, 0.72, r) * vColor.a;
  outColor = vec4(col, alpha);
}
`;

const LINE_VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aColor;
uniform mat4 uViewProj;
out vec4 vColor;
void main() {
  gl_Position = uViewProj * vec4(aPos, 1.0);
  vColor = aColor;
}
`;

const LINE_FRAG_SRC = `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 outColor;
void main() {
  outColor = vColor;
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function linkProgram(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

export const VisionsDomainSpace3D: React.FC<VisionsDomainSpace3DProps> = ({
  visions,
  edges,
  groupBoxes,
  capabilities,
  attachedCapabilities,
  selectedVisionId,
  onSelectVision,
  onDrillDownVision,
  onPersistAutoGroups,
  onAttachCapability,
  onUpdateVisionTags,
}) => {
  const { theme } = useATAXTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const webglCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [camera, setCamera] = useState<CameraState>(DEFAULT_CAMERA);
  const [hoveredVisionId, setHoveredVisionId] = useState<string | null>(null);
  const [showEdges, setShowEdges] = useState(true);
  const [showAutoGroups, setShowAutoGroups] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<DomainSpaceSearchHit[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [autoGroupThreshold, setAutoGroupThreshold] = useState(0.62);
  const [autoGroupingBusy, setAutoGroupingBusy] = useState(false);
  const [autoGroupMessage, setAutoGroupMessage] = useState<string | null>(null);
  const [weights, setWeights] = useState<VisionSimilarityWeights>(DEFAULT_VISION_SIMILARITY_WEIGHTS);
  const [newTagInput, setNewTagInput] = useState('');
  const [savingTags, setSavingTags] = useState(false);
  const [suggestions, setSuggestions] = useState<CapabilitySuggestionItem[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [renderMode, setRenderMode] = useState<'webgl2' | 'canvas2d'>('webgl2');
  const [perfStats, setPerfStats] = useState<{ frameMs: number; visible: number; total: number }>({
    frameMs: 0,
    visible: 0,
    total: 0,
  });

  const projectedRef = useRef<ProjectedNode[]>([]);
  const dragRef = useRef<{
    active: boolean;
    mode: 'orbit' | 'pan';
    startX: number;
    startY: number;
    startCamera: CameraState;
    moved: boolean;
  } | null>(null);

  // Memoize coordinates & 3D spatial grid outside render loops
  const visionCoords = useMemo(() => {
    const map = new Map<string, DomainCoordinate3D>();
    const grid = new SpatialGrid3D<VisionGraphNodeData>(180);
    for (const v of visions) {
      const coord = v.domainCoordinate || projectDomainTagsTo3D(resolveVisionTagEntries(v));
      map.set(v.id, coord);
      grid.upsert({ id: v.id, x: coord.x, y: coord.y, z: coord.z, payload: v });
    }
    return { map, grid };
  }, [visions]);

  const autoGroups = useMemo(
    () => groupBoxes.filter((g) => g.scopeKey === 'visions:root' && g.autoGenerated),
    [groupBoxes],
  );

  const selectedVision = useMemo(
    () => visions.find((v) => v.id === selectedVisionId) || null,
    [visions, selectedVisionId],
  );

  const selectedAttachedCaps = useMemo(() => {
    if (!selectedVision) return [];
    const scope = `visions:vision:${selectedVision.id}`;
    return attachedCapabilities.filter(
      (a) => a.scopeKey === scope || a.scopeKey === 'visions:root',
    );
  }, [attachedCapabilities, selectedVision]);

  const similarityList = useMemo<VisionSimilarityBreakdown[]>(() => {
    if (!selectedVision) return [];
    return visions
      .filter((v) => v.id !== selectedVision.id)
      .map((other) => computeVisionSimilarity(selectedVision, other, weights))
      .sort((a, b) => b.aggregate - a.aggregate)
      .slice(0, 6);
  }, [selectedVision, visions, weights]);

  // Capability autocomplete when a selected vision has an empty capabilities handle
  useEffect(() => {
    if (!selectedVision) {
      setSuggestions([]);
      return;
    }
    const attachedIds = selectedAttachedCaps.map((a) => a.targetId);
    let cancelled = false;
    setLoadingSuggestions(true);
    const localSuggestions = suggestCapabilitiesForVision(selectedVision, capabilities, {
      attachedCapabilityIds: attachedIds,
      limit: 5,
      minScore: 0.08,
    });
    setSuggestions(localSuggestions);

    fetch('/api/domain-space/visions/autocomplete-capabilities', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visionId: selectedVision.id,
        vision: selectedVision,
        attachedCapabilityIds: attachedIds,
        limit: 5,
      }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data && Array.isArray(data.suggestions) && data.suggestions.length > 0) {
          setSuggestions(data.suggestions);
        }
      })
      .catch(() => {
        // Local domain-similarity suggestions already populated
      })
      .finally(() => {
        if (!cancelled) setLoadingSuggestions(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedVision, selectedAttachedCaps, capabilities]);

  const searchHitMap = useMemo(() => {
    const m = new Map<string, DomainSpaceSearchHit>();
    for (const hit of searchHits) m.set(hit.entityId, hit);
    return m;
  }, [searchHits]);

  // WebGL2 persistent resources
  const glStateRef = useRef<{
    gl: WebGL2RenderingContext;
    nodeProg: WebGLProgram;
    lineProg: WebGLProgram;
    quadVbo: WebGLBuffer;
    instanceVbo: WebGLBuffer;
    lineVbo: WebGLBuffer;
    nodeVao: WebGLVertexArrayObject;
    lineVao: WebGLVertexArrayObject;
  } | null>(null);

  useEffect(() => {
    const canvas = webglCanvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: true, powerPreference: 'high-performance' });
    if (!gl) {
      setRenderMode('canvas2d');
      return;
    }
    const nodeProg = linkProgram(gl, NODE_VERT_SRC, NODE_FRAG_SRC);
    const lineProg = linkProgram(gl, LINE_VERT_SRC, LINE_FRAG_SRC);
    if (!nodeProg || !lineProg) {
      setRenderMode('canvas2d');
      return;
    }

    const quadData = new Float32Array([
      -1, -1, 1, -1, -1, 1,
      -1, 1, 1, -1, 1, 1,
    ]);
    const quadVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, quadData, gl.STATIC_DRAW);

    const instanceVbo = gl.createBuffer()!;
    const nodeVao = gl.createVertexArray()!;
    gl.bindVertexArray(nodeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // Instance stride: 9 floats (3 pos, 1 radius, 4 color, 1 highlight) = 36 bytes
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceVbo);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 36, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 36, 12);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 36, 16);
    gl.vertexAttribDivisor(3, 1);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, 36, 32);
    gl.vertexAttribDivisor(4, 1);

    const lineVbo = gl.createBuffer()!;
    const lineVao = gl.createVertexArray()!;
    gl.bindVertexArray(lineVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, lineVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);

    glStateRef.current = { gl, nodeProg, lineProg, quadVbo, instanceVbo, lineVbo, nodeVao, lineVao };
    setRenderMode('webgl2');

    return () => {
      gl.deleteBuffer(quadVbo);
      gl.deleteBuffer(instanceVbo);
      gl.deleteBuffer(lineVbo);
      gl.deleteVertexArray(nodeVao);
      gl.deleteVertexArray(lineVao);
      gl.deleteProgram(nodeProg);
      gl.deleteProgram(lineProg);
      glStateRef.current = null;
    };
  }, []);

  // Demand-driven render function (zero idle rAF loop)
  const renderFrame = useCallback(() => {
    const t0 = performance.now();
    const container = containerRef.current;
    const glCanvas = webglCanvasRef.current;
    const overlayCanvas = overlayCanvasRef.current;
    if (!container || !overlayCanvas) return;

    const rect = container.getBoundingClientRect();
    const width = Math.max(320, Math.floor(rect.width));
    const height = Math.max(280, Math.floor(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    if (overlayCanvas.width !== Math.floor(width * dpr) || overlayCanvas.height !== Math.floor(height * dpr)) {
      overlayCanvas.width = Math.floor(width * dpr);
      overlayCanvas.height = Math.floor(height * dpr);
    }
    if (glCanvas && (glCanvas.width !== Math.floor(width * dpr) || glCanvas.height !== Math.floor(height * dpr))) {
      glCanvas.width = Math.floor(width * dpr);
      glCanvas.height = Math.floor(height * dpr);
    }

    const cosPitch = Math.cos(camera.pitch);
    const eye: [number, number, number] = [
      camera.targetX + camera.distance * cosPitch * Math.sin(camera.yaw),
      camera.targetY + camera.distance * Math.sin(camera.pitch),
      camera.targetZ + camera.distance * cosPitch * Math.cos(camera.yaw),
    ];
    const center: [number, number, number] = [camera.targetX, camera.targetY, camera.targetZ];
    const proj = createMat4Perspective((48 * Math.PI) / 180, width / height, 5, 5000);
    const view = createMat4LookAt(eye, center, [0, 1, 0]);
    const viewProj = multiplyMat4(proj, view);

    // Project & frustum-cull visions + compute 3-tier LOD
    const projected: ProjectedNode[] = [];
    let visibleCount = 0;
    const accentHex = theme.colors.accent || '#10B981';

    for (const v of visions) {
      const coord = visionCoords.map.get(v.id) || {
        x: 0,
        y: 0,
        z: 0,
        projectionVersion: DOMAIN_SPACE_PROJECTION_VERSION,
        tagSignature: 'empty',
        tagCount: 0,
      };
      const p = projectPoint(viewProj, coord.x, coord.y, coord.z, width, height);
      const isSelected = v.id === selectedVisionId;
      const isHovered = v.id === hoveredVisionId;
      const isHit = searchHitMap.has(v.id);
      const baseRadius = 15 + Math.min(12, v.goalsCount * 2.2);
      const radiusPx = Math.max(6, Math.min(42, (baseRadius * 480) / Math.max(p.w, 1)));
      const lod: 0 | 1 | 2 =
        isSelected || isHovered || isHit
          ? 0
          : p.w < 780 && visions.length <= 180
            ? 0
            : p.w < 1450 && visions.length <= 360
              ? 1
              : 2;

      const colorHex =
        v.status === 'blocked'
          ? '#EF4444'
          : v.status === 'completed'
            ? '#22C55E'
            : v.status === 'active'
              ? accentHex
              : '#38BDF8';

      if (p.inFrustum) visibleCount += 1;
      projected.push({
        vision: v,
        coord,
        screenX: p.sx,
        screenY: p.sy,
        depth: p.w,
        radiusPx,
        visible: p.inFrustum,
        lod,
        colorHex,
      });
    }
    projected.sort((a, b) => b.depth - a.depth);
    projectedRef.current = projected;

    // 1. WebGL2 GPU-backed instanced pass
    const glState = glStateRef.current;
    if (glState && glCanvas) {
      const { gl, nodeProg, lineProg, instanceVbo, lineVbo, nodeVao, lineVao } = glState;
      gl.viewport(0, 0, glCanvas.width, glCanvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.enable(gl.DEPTH_TEST);

      // Build line vertices: subtle 3D spatial reference axes + vision edges
      const lineFloats: number[] = [];
      const pushLine = (
        x1: number, y1: number, z1: number,
        x2: number, y2: number, z2: number,
        r: number, g: number, b: number, a: number,
      ) => {
        lineFloats.push(x1, y1, z1, r, g, b, a, x2, y2, z2, r, g, b, a);
      };

      // Subtle reference grid on Y=0 plane
      const gridHalf = DOMAIN_SPACE_WORLD_RADIUS;
      const step = 140;
      for (let g = -gridHalf; g <= gridHalf; g += step) {
        pushLine(-gridHalf, 0, g, gridHalf, 0, g, 0.45, 0.55, 0.7, 0.14);
        pushLine(g, 0, -gridHalf, g, 0, gridHalf, 0.45, 0.55, 0.7, 0.14);
      }
      // Subtle axis guides (pure geometric reference, no semantic categories)
      pushLine(-gridHalf, 0, 0, gridHalf, 0, 0, 0.55, 0.65, 0.85, 0.28);
      pushLine(0, -gridHalf, 0, 0, gridHalf, 0, 0.55, 0.65, 0.85, 0.28);
      pushLine(0, 0, -gridHalf, 0, 0, gridHalf, 0.55, 0.65, 0.85, 0.28);

      if (showEdges) {
        for (const edge of edges) {
          const src = visionCoords.map.get(edge.source);
          const dst = visionCoords.map.get(edge.target);
          if (!src || !dst) continue;
          pushLine(src.x, src.y, src.z, dst.x, dst.y, dst.z, 0.35, 0.8, 0.95, 0.55);
        }
      }

      // Draw similarity links for selected vision
      if (selectedVision) {
        const src = visionCoords.map.get(selectedVision.id);
        if (src) {
          for (const sim of similarityList.slice(0, 4)) {
            if (sim.aggregate < 0.2) continue;
            const dst = visionCoords.map.get(sim.rightVisionId);
            if (!dst) continue;
            pushLine(src.x, src.y, src.z, dst.x, dst.y, dst.z, 0.96, 0.68, 0.22, 0.35 + sim.aggregate * 0.5);
          }
        }
      }

      if (lineFloats.length > 0) {
        gl.useProgram(lineProg);
        gl.uniformMatrix4fv(gl.getUniformLocation(lineProg, 'uViewProj'), false, viewProj);
        gl.bindVertexArray(lineVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, lineVbo);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(lineFloats), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.LINES, 0, lineFloats.length / 7);
      }

      // Build instanced vision orb buffer (only frustum-visible visions)
      const visibleNodes = projected.filter((n) => n.visible);
      if (visibleNodes.length > 0) {
        const instData = new Float32Array(visibleNodes.length * 9);
        for (let i = 0; i < visibleNodes.length; i += 1) {
          const n = visibleNodes[i];
          const [r, g, b] = hexToRgbNormalized(n.colorHex);
          const isSelected = n.vision.id === selectedVisionId;
          const isHovered = n.vision.id === hoveredVisionId;
          const isHit = searchHitMap.has(n.vision.id);
          const off = i * 9;
          instData[off + 0] = n.coord.x;
          instData[off + 1] = n.coord.y;
          instData[off + 2] = n.coord.z;
          instData[off + 3] = 15 + Math.min(12, n.vision.goalsCount * 2.2) + (isSelected ? 6 : isHit ? 4 : 0);
          instData[off + 4] = r;
          instData[off + 5] = g;
          instData[off + 6] = b;
          instData[off + 7] = searchHitMap.size > 0 && !isHit && !isSelected ? 0.32 : 0.95;
          instData[off + 8] = isSelected ? 1.0 : isHovered || isHit ? 0.75 : 0.0;
        }
        gl.depthMask(false);
        gl.useProgram(nodeProg);
        gl.uniformMatrix4fv(gl.getUniformLocation(nodeProg, 'uViewProj'), false, viewProj);
        gl.uniform2f(gl.getUniformLocation(nodeProg, 'uViewport'), width, height);
        gl.bindVertexArray(nodeVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, instanceVbo);
        gl.bufferData(gl.ARRAY_BUFFER, instData, gl.DYNAMIC_DRAW);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, visibleNodes.length);
        gl.depthMask(true);
      }
      gl.bindVertexArray(null);
    }

    // 2. 2D Overlay pass: auto-group hulls, Canvas2D fallback orbs, and LOD labels
    const ctx = overlayCanvas.getContext('2d');
    if (ctx) {
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      // Translucent 3D auto-group hulls
      if (showAutoGroups && autoGroups.length > 0) {
        for (const grp of autoGroups) {
          const memberIds = grp.memberVisionIds || [];
          const memberPts = memberIds
            .map((id) => projected.find((p) => p.vision.id === id))
            .filter((p): p is ProjectedNode => Boolean(p && p.visible));
          if (memberPts.length < 2) continue;

          const cx = memberPts.reduce((s, p) => s + p.screenX, 0) / memberPts.length;
          const cy = memberPts.reduce((s, p) => s + p.screenY, 0) / memberPts.length;
          let maxR = 46;
          for (const p of memberPts) {
            const d = Math.hypot(p.screenX - cx, p.screenY - cy) + p.radiusPx + 22;
            if (d > maxR) maxR = d;
          }
          ctx.beginPath();
          ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
          ctx.fillStyle = `${grp.color}18`;
          ctx.fill();
          ctx.strokeStyle = `${grp.color}88`;
          ctx.lineWidth = 1.5;
          ctx.setLineDash([6, 4]);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.font = '600 11px Inter, system-ui, sans-serif';
          ctx.fillStyle = grp.color;
          ctx.textAlign = 'center';
          ctx.fillText(
            `${grp.title} (${memberIds.length})`,
            cx,
            cy - maxR - 8,
          );
        }
      }

      // Canvas 2D software fallback orbs if WebGL2 unavailable
      if (!glState) {
        for (const n of projected) {
          if (!n.visible) continue;
          ctx.beginPath();
          ctx.arc(n.screenX, n.screenY, n.radiusPx, 0, Math.PI * 2);
          ctx.fillStyle = n.colorHex;
          ctx.globalAlpha = searchHitMap.size > 0 && !searchHitMap.has(n.vision.id) ? 0.35 : 0.9;
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }

      // LOD labels (only Tier 0 and Tier 1 to keep large graphs fast and legible)
      let labelBudget = 60;
      for (let i = projected.length - 1; i >= 0 && labelBudget > 0; i -= 1) {
        const n = projected[i];
        if (!n.visible || n.lod === 2) continue;
        labelBudget -= 1;
        const isSelected = n.vision.id === selectedVisionId;
        const isHit = searchHitMap.has(n.vision.id);

        if (isSelected || isHit) {
          ctx.beginPath();
          ctx.arc(n.screenX, n.screenY, n.radiusPx + 5, 0, Math.PI * 2);
          ctx.strokeStyle = isSelected ? '#F59E0B' : '#38BDF8';
          ctx.lineWidth = 2;
          ctx.stroke();
        }

        const labelY = n.screenY + n.radiusPx + 14;
        ctx.font = isSelected ? '600 12px Inter, system-ui, sans-serif' : '500 11px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        const title = n.vision.title.length > 34 ? `${n.vision.title.slice(0, 33)}…` : n.vision.title;
        const textW = ctx.measureText(title).width;
        ctx.fillStyle = theme.mode === 'light' ? 'rgba(255,255,255,0.85)' : 'rgba(10,14,22,0.82)';
        ctx.fillRect(n.screenX - textW / 2 - 6, labelY - 11, textW + 12, 16);
        ctx.fillStyle = theme.colors.textPrimary || '#F8FAFC';
        ctx.fillText(title, n.screenX, labelY);

        if (n.lod === 0 && (n.vision.domainTags?.length || 0) > 0) {
          const tagsPreview = (n.vision.domainTags || []).slice(0, 2).join(' · ');
          ctx.font = '500 10px Inter, system-ui, sans-serif';
          ctx.fillStyle = theme.colors.textSecondary || '#94A3B8';
          ctx.fillText(tagsPreview, n.screenX, labelY + 13);
        }
      }

      ctx.restore();
    }

    const elapsed = performance.now() - t0;
    setPerfStats({ frameMs: Number(elapsed.toFixed(2)), visible: visibleCount, total: visions.length });
  }, [
    autoGroups,
    camera,
    edges,
    hoveredVisionId,
    searchHitMap,
    selectedVision,
    selectedVisionId,
    showAutoGroups,
    showEdges,
    similarityList,
    theme,
    visionCoords,
    visions,
  ]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(renderFrame);
    return () => window.cancelAnimationFrame(raf);
  }, [renderFrame]);

  useEffect(() => {
    const onResize = () => window.requestAnimationFrame(renderFrame);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [renderFrame]);

  const pickVisionAt = useCallback((clientX: number, clientY: number): VisionGraphNodeData | null => {
    const canvas = overlayCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    // Iterate front-to-back
    const nodes = projectedRef.current;
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const n = nodes[i];
      if (!n.visible) continue;
      const dist = Math.hypot(x - n.screenX, y - n.screenY);
      if (dist <= Math.max(14, n.radiusPx + 6)) {
        return n.vision;
      }
    }
    return null;
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      mode: e.shiftKey || e.button === 2 ? 'pan' : 'orbit',
      startX: e.clientX,
      startY: e.clientY,
      startCamera: camera,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (drag?.active) {
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (Math.hypot(dx, dy) > 3) drag.moved = true;
      if (drag.mode === 'orbit') {
        setCamera({
          ...drag.startCamera,
          yaw: drag.startCamera.yaw - dx * 0.007,
          pitch: Math.max(-1.42, Math.min(1.42, drag.startCamera.pitch + dy * 0.007)),
        });
      } else {
        const panScale = drag.startCamera.distance * 0.0014;
        const cosYaw = Math.cos(drag.startCamera.yaw);
        const sinYaw = Math.sin(drag.startCamera.yaw);
        setCamera({
          ...drag.startCamera,
          targetX: drag.startCamera.targetX - dx * cosYaw * panScale,
          targetZ: drag.startCamera.targetZ + dx * sinYaw * panScale,
          targetY: drag.startCamera.targetY + dy * panScale,
        });
      }
      return;
    }

    const hit = pickVisionAt(e.clientX, e.clientY);
    setHoveredVisionId(hit ? hit.id : null);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag && !drag.moved) {
      const hit = pickVisionAt(e.clientX, e.clientY);
      onSelectVision(hit ? hit.id : null);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const hit = pickVisionAt(e.clientX, e.clientY);
    if (hit) {
      onDrillDownVision(hit);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    setCamera((prev) => ({
      ...prev,
      distance: Math.max(220, Math.min(2600, prev.distance * (e.deltaY > 0 ? 1.1 : 0.91))),
    }));
  };

  const focusOnVision = (visionId: string) => {
    const coord = visionCoords.map.get(visionId);
    if (!coord) return;
    onSelectVision(visionId);
    setCamera((prev) => ({
      ...prev,
      targetX: coord.x,
      targetY: coord.y,
      targetZ: coord.z,
      distance: Math.min(prev.distance, 620),
    }));
  };

  const handleSpatialSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits([]);
      return;
    }
    setSearchLoading(true);
    const explicitTags = q
      .split(/[,\s]+/)
      .filter((tok) => tok.startsWith('#'))
      .map((tok) => tok.slice(1));

    // Immediate local spatial search for zero-latency feedback
    const localRes = searchDomainSpace(
      visions.map((v) => ({
        entityType: 'vision' as const,
        entityId: v.id,
        readableKey: v.readableKey,
        title: v.title,
        description: v.description,
        tags: resolveVisionTagEntries(v),
        coordinate: visionCoords.map.get(v.id),
      })),
      { query: q, tags: explicitTags, entityTypes: ['vision'], limit: 12 },
    );
    setSearchHits(localRes.hits);
    if (localRes.hits[0]) {
      focusOnVision(localRes.hits[0].entityId);
    }

    try {
      const res = await fetch('/api/domain-space/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: q, tags: explicitTags, entityTypes: ['vision'], limit: 12 }),
      });
      if (res.ok) {
        const remote = await res.json();
        if (Array.isArray(remote?.hits)) {
          setSearchHits(remote.hits);
          if (remote.hits[0]) focusOnVision(remote.hits[0].entityId);
        }
      }
    } catch {
      // Keep local spatial results
    } finally {
      setSearchLoading(false);
    }
  };

  const handleRunAutoGroups = async () => {
    setAutoGroupingBusy(true);
    setAutoGroupMessage(null);
    try {
      const result = computeAutoVisionGroups(visions, {
        scopeKey: 'visions:root',
        enterThreshold: autoGroupThreshold,
        exitThreshold: Math.max(0.4, autoGroupThreshold - 0.12),
        minMembers: 2,
        maxGroupsPerVision: 2,
        weights,
        existingGroupBoxes: groupBoxes,
      });
      await onPersistAutoGroups(result.groupBoxes);
      setAutoGroupMessage(
        `${result.autoGroups.length} cluster(s) · +${result.createdCount} new, ${result.updatedCount} updated, ${result.unchangedCount} stable`,
      );
    } catch (err) {
      setAutoGroupMessage(err instanceof Error ? err.message : 'Auto-grouping failed');
    } finally {
      setAutoGroupingBusy(false);
    }
  };

  const handleAddExplicitTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedVision) return;
    const slug = canonicalizeDomainTag(newTagInput);
    if (!slug) return;
    const existingExplicit = resolveVisionTagEntries(selectedVision)
      .filter((t) => t.provenance === 'explicit')
      .map((t) => t.slug);
    const nextTags = Array.from(new Set([...existingExplicit, slug]));
    setSavingTags(true);
    try {
      await fetch('/api/domain-space/entity-tags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: 'vision',
          entityId: selectedVision.id,
          provenance: 'explicit',
          tags: nextTags,
        }),
      }).catch(() => undefined);
      if (onUpdateVisionTags) {
        await onUpdateVisionTags(selectedVision.id, nextTags);
      }
      setNewTagInput('');
    } finally {
      setSavingTags(false);
    }
  };

  const selectedCoord = selectedVision ? visionCoords.map.get(selectedVision.id) : null;
  const selectedTagEntries = selectedVision ? resolveVisionTagEntries(selectedVision) : [];

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full overflow-hidden select-none"
      style={{ background: theme.colors.canvasBackground || '#070B12' }}
    >
      <canvas
        ref={webglCanvasRef}
        className="absolute inset-0 w-full h-full pointer-events-none"
      />
      <canvas
        ref={overlayCanvasRef}
        className="absolute inset-0 w-full h-full cursor-grab active:cursor-grabbing"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onWheel={handleWheel}
        onContextMenu={(e) => e.preventDefault()}
      />

      {/* Top Spatial Search & Auto-Group Controls */}
      <div
        className="absolute top-3 left-3 z-20 flex flex-wrap items-center gap-2 p-2 rounded-xl border backdrop-blur-md"
        style={{
          background: `${theme.colors.surface || '#0F172A'}E6`,
          borderColor: theme.colors.border || 'rgba(148,163,184,0.2)',
          color: theme.colors.textPrimary || '#F8FAFC',
        }}
      >
        <form onSubmit={handleSpatialSearch} className="flex items-center gap-1.5">
          <Search className="w-3.5 h-3.5 opacity-70" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Spatial search (text or #domain-tag)…"
            className="bg-transparent text-xs outline-none w-56 placeholder:opacity-50"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSearchHits([]);
              }}
              className="p-0.5 rounded hover:bg-white/10"
              title="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="submit"
            disabled={searchLoading}
            className="px-2 py-1 text-[11px] font-medium rounded-md border border-white/15 hover:bg-white/10"
          >
            {searchLoading ? '…' : 'Lookup'}
          </button>
        </form>

        <div className="h-4 w-px bg-white/15" />

        <button
          type="button"
          onClick={handleRunAutoGroups}
          disabled={autoGroupingBusy || visions.length < 2}
          className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded-md border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 disabled:opacity-40"
          title="Create or update idempotent GroupBox clusters for similar visions"
        >
          <FolderKanban className="w-3.5 h-3.5" />
          {autoGroupingBusy ? 'Grouping…' : `Auto-Group (${Math.round(autoGroupThreshold * 100)}%)`}
        </button>

        <input
          type="range"
          min={0.4}
          max={0.9}
          step={0.02}
          value={autoGroupThreshold}
          onChange={(e) => setAutoGroupThreshold(Number(e.target.value))}
          className="w-20 accent-cyan-400"
          title="Auto-group similarity enter threshold"
        />

        <button
          type="button"
          onClick={() => setShowEdges((v) => !v)}
          className={`px-2 py-1 text-[11px] rounded-md border ${showEdges ? 'border-emerald-500/40 bg-emerald-500/15' : 'border-white/15 opacity-60'}`}
        >
          Edges
        </button>
        <button
          type="button"
          onClick={() => setShowAutoGroups((v) => !v)}
          className={`px-2 py-1 text-[11px] rounded-md border ${showAutoGroups ? 'border-violet-500/40 bg-violet-500/15' : 'border-white/15 opacity-60'}`}
        >
          Groups ({autoGroups.length})
        </button>
        <button
          type="button"
          onClick={() => setCamera(DEFAULT_CAMERA)}
          className="p-1.5 rounded-md border border-white/15 hover:bg-white/10"
          title="Reset 3D camera"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Auto-group status toast */}
      {autoGroupMessage && (
        <div
          className="absolute top-16 left-3 z-20 px-3 py-1.5 rounded-lg text-[11px] border backdrop-blur-md"
          style={{
            background: `${theme.colors.surface || '#0F172A'}E6`,
            borderColor: 'rgba(6,182,212,0.45)',
            color: theme.colors.textPrimary || '#F8FAFC',
          }}
        >
          {autoGroupMessage}
        </div>
      )}

      {/* Search Results Drawer */}
      {searchHits.length > 0 && (
        <div
          className="absolute top-16 left-3 z-20 w-72 max-h-64 overflow-y-auto rounded-xl border p-2 space-y-1 backdrop-blur-md"
          style={{
            background: `${theme.colors.surface || '#0F172A'}F0`,
            borderColor: theme.colors.border || 'rgba(148,163,184,0.2)',
            color: theme.colors.textPrimary || '#F8FAFC',
          }}
        >
          <div className="flex items-center justify-between text-[11px] font-semibold opacity-75 px-1">
            <span>Spatial Matches ({searchHits.length})</span>
            <button type="button" onClick={() => setSearchHits([])}>
              <X className="w-3 h-3" />
            </button>
          </div>
          {searchHits.map((hit) => (
            <button
              key={hit.entityId}
              type="button"
              onClick={() => focusOnVision(hit.entityId)}
              className="w-full text-left p-1.5 rounded-lg hover:bg-white/10 transition-colors"
            >
              <div className="flex items-center justify-between gap-2 text-xs font-medium">
                <span className="truncate">{hit.title}</span>
                <span className="text-[10px] font-mono text-cyan-400">
                  {Math.round(hit.score * 100)}%
                </span>
              </div>
              {hit.matchedTags.length > 0 && (
                <div className="text-[10px] opacity-70 truncate mt-0.5">
                  Tags: {hit.matchedTags.slice(0, 3).join(', ')}
                </div>
              )}
            </button>
          ))}
        </div>
      )}

      {/* Bottom-left Telemetry & Controls Legend */}
      <div
        className="absolute bottom-3 left-3 z-20 flex items-center gap-3 px-3 py-1.5 rounded-lg border text-[11px] backdrop-blur-md"
        style={{
          background: `${theme.colors.surface || '#0F172A'}DD`,
          borderColor: theme.colors.border || 'rgba(148,163,184,0.2)',
          color: theme.colors.textSecondary || '#94A3B8',
        }}
      >
        <span className="flex items-center gap-1 font-medium">
          <Compass className="w-3.5 h-3.5 text-cyan-400" />
          {renderMode === 'webgl2' ? 'WebGL2 Instanced' : 'Canvas 2D'}
        </span>
        <span>{perfStats.visible}/{perfStats.total} visible</span>
        <span>{perfStats.frameMs} ms</span>
        <span className="hidden md:inline opacity-75">
          Drag: orbit · Shift+drag: pan · Scroll: zoom · Double-click: open Goals
        </span>
      </div>

      {/* Right-Hand Vision Domain-Space Inspector */}
      {selectedVision && selectedCoord && (
        <div
          className="absolute top-3 right-3 bottom-3 z-20 w-80 overflow-y-auto rounded-xl border p-3.5 space-y-3.5 backdrop-blur-md"
          style={{
            background: `${theme.colors.surface || '#0F172A'}F2`,
            borderColor: theme.colors.border || 'rgba(148,163,184,0.25)',
            color: theme.colors.textPrimary || '#F8FAFC',
          }}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10px] font-mono uppercase tracking-wider opacity-65">
                {selectedVision.readableKey} · {selectedVision.goalsCount} Goals
              </div>
              <h3 className="text-sm font-semibold leading-snug truncate">{selectedVision.title}</h3>
            </div>
            <button
              type="button"
              onClick={() => onSelectVision(null)}
              className="p-1 rounded hover:bg-white/10"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => onDrillDownVision(selectedVision)}
            className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-medium bg-emerald-500/20 border border-emerald-500/40 hover:bg-emerald-500/30"
          >
            <Layers className="w-3.5 h-3.5" />
            Open Goals &amp; Tasks Hierarchy
          </button>

          {/* 3D Coordinates */}
          <div className="rounded-lg border border-white/10 p-2.5 space-y-1 bg-black/20">
            <div className="flex items-center justify-between text-[11px] font-medium">
              <span className="flex items-center gap-1">
                <Crosshair className="w-3.5 h-3.5 text-cyan-400" />
                3D Domain Coordinates
              </span>
              <span className="text-[10px] font-mono opacity-65">{selectedCoord.projectionVersion}</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5 text-[11px] font-mono">
              <div className="px-2 py-1 rounded bg-white/5">X: {selectedCoord.x.toFixed(1)}</div>
              <div className="px-2 py-1 rounded bg-white/5">Y: {selectedCoord.y.toFixed(1)}</div>
              <div className="px-2 py-1 rounded bg-white/5">Z: {selectedCoord.z.toFixed(1)}</div>
            </div>
          </div>

          {/* Domain Tags with Provenance */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1 text-[11px] font-semibold">
              <Tag className="w-3.5 h-3.5 text-amber-400" />
              Domain Tags ({selectedTagEntries.length})
            </div>
            <div className="flex flex-wrap gap-1">
              {selectedTagEntries.map((t) => (
                <span
                  key={t.slug}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] border ${
                    t.provenance === 'explicit'
                      ? 'border-emerald-500/40 bg-emerald-500/15'
                      : 'border-sky-500/35 bg-sky-500/10'
                  }`}
                  title={`Provenance: ${t.provenance} (confidence ${Math.round(t.confidence * 100)}%)`}
                >
                  <span>{t.slug}</span>
                  <span className="opacity-60 text-[9px]">
                    {t.provenance === 'explicit' ? 'exp' : 'ctx'}
                  </span>
                </span>
              ))}
            </div>
            <form onSubmit={handleAddExplicitTag} className="flex items-center gap-1 pt-1">
              <input
                type="text"
                value={newTagInput}
                onChange={(e) => setNewTagInput(e.target.value)}
                placeholder="Add explicit domain tag…"
                className="flex-1 px-2 py-1 text-[11px] rounded border border-white/15 bg-black/25 outline-none"
              />
              <button
                type="submit"
                disabled={savingTags || !newTagInput.trim()}
                className="px-2 py-1 text-[11px] rounded border border-white/15 hover:bg-white/10 disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </form>
          </div>

          {/* 3-Dimension Similarity Breakdown */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-semibold">
              <span className="flex items-center gap-1">
                <Sparkles className="w-3.5 h-3.5 text-violet-400" />
                Nearest Visions (3D Similarity)
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1 text-[10px] opacity-80">
              <label className="flex flex-col">
                In ({Math.round(weights.input * 100)}%)
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={weights.input}
                  onChange={(e) => setWeights((w) => ({ ...w, input: Number(e.target.value) }))}
                />
              </label>
              <label className="flex flex-col">
                Out ({Math.round(weights.output * 100)}%)
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={weights.output}
                  onChange={(e) => setWeights((w) => ({ ...w, output: Number(e.target.value) }))}
                />
              </label>
              <label className="flex flex-col">
                Dom ({Math.round(weights.domain * 100)}%)
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={weights.domain}
                  onChange={(e) => setWeights((w) => ({ ...w, domain: Number(e.target.value) }))}
                />
              </label>
            </div>
            <div className="space-y-1.5">
              {similarityList.map((sim) => {
                const other = visions.find((v) => v.id === sim.rightVisionId);
                if (!other) return null;
                return (
                  <button
                    key={sim.rightVisionId}
                    type="button"
                    onClick={() => focusOnVision(other.id)}
                    className="w-full text-left p-2 rounded-lg border border-white/10 hover:bg-white/10 space-y-1"
                  >
                    <div className="flex items-center justify-between text-[11px] font-medium">
                      <span className="truncate">{other.title}</span>
                      <span className="font-mono text-emerald-400">
                        {Math.round(sim.aggregate * 100)}%
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-[10px] font-mono opacity-75">
                      <span>In:{sim.inputSimilarity !== null ? `${Math.round(sim.inputSimilarity * 100)}%` : 'n/a'}</span>
                      <span>Out:{sim.outputSimilarity !== null ? `${Math.round(sim.outputSimilarity * 100)}%` : 'n/a'}</span>
                      <span>Dom:{sim.domainSimilarity !== null ? `${Math.round(sim.domainSimilarity * 100)}%` : 'n/a'}</span>
                    </div>
                  </button>
                );
              })}
              {similarityList.length === 0 && (
                <div className="text-[11px] opacity-60">Add another vision to compare similarity.</div>
              )}
            </div>
          </div>

          {/* Capability Autocomplete (when capabilities handle is empty) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-semibold">
              <span className="flex items-center gap-1">
                <Wand2 className="w-3.5 h-3.5 text-cyan-400" />
                Capability Suggestions
              </span>
              <span className="text-[10px] opacity-65">
                {selectedAttachedCaps.length === 0 ? 'Empty handle' : `${selectedAttachedCaps.length} attached`}
              </span>
            </div>
            {loadingSuggestions && suggestions.length === 0 ? (
              <div className="text-[11px] opacity-60">Ranking capabilities by domain similarity…</div>
            ) : suggestions.length > 0 ? (
              <div className="space-y-1.5">
                {suggestions.map((sug) => (
                  <div
                    key={sug.capabilityId}
                    className="p-2 rounded-lg border border-white/10 bg-black/20 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium truncate">{sug.capabilityName}</span>
                      <span className="text-[10px] font-mono text-cyan-400">
                        {Math.round(sug.score * 100)}%
                      </span>
                    </div>
                    <div className="text-[10px] opacity-70 leading-snug">{sug.explanation}</div>
                    {onAttachCapability && (
                      <button
                        type="button"
                        onClick={() => onAttachCapability(selectedVision, sug)}
                        className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-medium rounded border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25"
                      >
                        <Plus className="w-3 h-3" />
                        Attach Capability
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-[11px] opacity-60">
                No matching capabilities found yet. Add domain tags to improve suggestions.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
