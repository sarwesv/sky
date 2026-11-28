/**
 * Constellation figures (e.g. a bear for Ursa Major), drawn as images stretched onto the sky.
 *
 * Each illustration comes with three anchor stars: pixel (x, y) in the image ↔ RA/Dec.
 * As Stellarium does, we solve for the affine map P(x, y) = A + B·x + C·y that sends
 * those pixels to the anchors' 3D unit vectors, then tessellate the image and push
 * every vertex back onto the sphere (normalize). With anchors spread across the figure,
 * the art lines up with the real stars.
 *
 * Illustrations by Johan Meuris (Free Art License), from Stellarium's western sky culture.
 */
import {
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  Group,
  LinearMipmapLinearFilter,
  Mesh,
  OneFactor,
  ShaderMaterial,
  type Texture,
  TextureLoader,
} from 'three';
import { type Vec3, radecToVec } from '../astro/sky';

const DEG = Math.PI / 180;
const R_ART = 1005;
const GRID = 14;

export interface ArtEntry {
  id: string;
  file: string;
  size: [number, number];
  anchors: { x: number; y: number; ra: number; dec: number }[];
}

/** Solves v_k = A + B·x_k + C·y_k for the three anchors. Returns [A, B, C] or null if degenerate. */
export function solveArtTransform(anchors: { x: number; y: number; v: Vec3 }[]): [Vec3, Vec3, Vec3] | null {
  if (anchors.length < 3) return null;
  const [p, q, r] = anchors;
  // M = [[1, x, y]] rows; invert the 3×3 matrix.
  const m = [1, p.x, p.y, 1, q.x, q.y, 1, r.x, r.y];
  const det =
    m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
  if (Math.abs(det) < 1e-9) return null;
  const inv = [
    (m[4] * m[8] - m[5] * m[7]) / det,
    (m[2] * m[7] - m[1] * m[8]) / det,
    (m[1] * m[5] - m[2] * m[4]) / det,
    (m[5] * m[6] - m[3] * m[8]) / det,
    (m[0] * m[8] - m[2] * m[6]) / det,
    (m[2] * m[3] - m[0] * m[5]) / det,
    (m[3] * m[7] - m[4] * m[6]) / det,
    (m[1] * m[6] - m[0] * m[7]) / det,
    (m[0] * m[4] - m[1] * m[3]) / det,
  ];
  const out: [Vec3, Vec3, Vec3] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let c = 0; c < 3; c++) {
    const b = [p.v[c], q.v[c], r.v[c]];
    for (let row = 0; row < 3; row++) out[row][c] = inv[row * 3] * b[0] + inv[row * 3 + 1] * b[1] + inv[row * 3 + 2] * b[2];
  }
  return out;
}

/** Unit vector on the sky for image pixel (x, y). */
export function artPixelToVec([A, B, C]: [Vec3, Vec3, Vec3], x: number, y: number): Vec3 {
  const v: Vec3 = [A[0] + B[0] * x + C[0] * y, A[1] + B[1] * x + C[1] * y, A[2] + B[2] * x + C[2] * y];
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

const vertex = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
const fragment = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uOpacity;
  varying vec2 vUv;
  void main() {
    vec3 c = texture2D(uMap, vUv).rgb * uOpacity;
    // Black background = transparent: additive, premultiplied (works over the camera feed too).
    gl_FragColor = vec4(c, max(c.r, max(c.g, c.b)));
  }
`;

interface Figure {
  entry: ArtEntry;
  mesh: Mesh | null;
  material: ShaderMaterial | null;
  loading: boolean;
  opacity: number;
}

export class ConstellationArt {
  readonly group = new Group();
  private figures = new Map<string, Figure>();
  private loader = new TextureLoader();

  constructor(
    entries: ArtEntry[],
    private baseUrl: string,
  ) {
    for (const e of entries) this.figures.set(e.id, { entry: e, mesh: null, material: null, loading: false, opacity: 0 });
    this.group.renderOrder = 0;
  }

  has(id: string) {
    return this.figures.has(id);
  }

  private ensure(f: Figure) {
    if (f.mesh || f.loading) return;
    f.loading = true;
    this.loader.load(
      `${this.baseUrl}data/art/${f.entry.file}`,
      (tex) => this.build(f, tex),
      undefined,
      () => (f.loading = false),
    );
  }

  private build(f: Figure, tex: Texture) {
    const { entry } = f;
    const t = solveArtTransform(
      entry.anchors.map((a) => ({ x: a.x, y: a.y, v: radecToVec(a.ra * DEG, a.dec * DEG) })),
    );
    if (!t) return;
    tex.minFilter = LinearMipmapLinearFilter;
    tex.anisotropy = 4;
    const [w, h] = entry.size;
    const n = GRID + 1;
    const pos = new Float32Array(n * n * 3);
    const uv = new Float32Array(n * n * 2);
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const x = (i / GRID) * w;
        const y = (j / GRID) * h;
        const v = artPixelToVec(t, x, y);
        const k = j * n + i;
        pos.set([v[0] * R_ART, v[1] * R_ART, v[2] * R_ART], k * 3);
        uv.set([i / GRID, 1 - j / GRID], k * 2); // image y runs down; texture v runs up
      }
    const idx: number[] = [];
    for (let j = 0; j < GRID; j++)
      for (let i = 0; i < GRID; i++) {
        const a = j * n + i;
        idx.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
      }
    const geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(pos, 3));
    geom.setAttribute('uv', new BufferAttribute(uv, 2));
    geom.setIndex(idx);
    f.material = new ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: fragment,
      uniforms: { uMap: { value: tex }, uOpacity: { value: 0 } },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: 2, // DoubleSide: we view the sphere from inside
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneFactor,
    });
    f.mesh = new Mesh(geom, f.material);
    f.mesh.frustumCulled = false;
    f.mesh.renderOrder = 0;
    f.mesh.visible = false;
    this.group.add(f.mesh);
    f.loading = false;
  }

  /**
   * Fades figures toward their target opacity.
   * @param all       opacity for every figure (0 = figures off)
   * @param highlight a constellation shown brighter (e.g. the selected one), even when figures are off
   */
  update(dt: number, all: number, highlight: string | null, highlightOpacity: number) {
    const k = 1 - Math.exp(-dt / 0.25);
    for (const [id, f] of this.figures) {
      const target = id === highlight ? Math.max(highlightOpacity, all) : all;
      if (target > 0) this.ensure(f);
      f.opacity += (target - f.opacity) * k;
      if (Math.abs(f.opacity - target) < 0.002) f.opacity = target;
      if (f.mesh && f.material) {
        f.mesh.visible = f.opacity > 0.003;
        f.material.uniforms.uOpacity.value = f.opacity;
      }
    }
  }
}
