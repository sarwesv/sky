/**
 * WebGL sky renderer.
 *
 * World frame is ENU (x East, y North, z Up). Everything fixed to the celestial sphere
 * (stars, constellation lines, planets, Moon) lives in `skyGroup`, defined in the EQJ
 * frame; its matrix is the EQJ→ENU rotation for the current time and place. The camera
 * sits at the origin and its quaternion is the device attitude (screen→ENU).
 */
import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  CustomBlending,
  Group,
  LineBasicMaterial,
  LineLoop,
  LineSegments,
  Matrix4,
  Mesh,
  OneFactor,
  PerspectiveCamera,
  SRGBColorSpace,
  Points,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  WebGLRenderer,
} from 'three';
import type { Catalog } from '../catalog';
import { ConstellationArt, type ArtEntry } from './art';
import { type BodyState, BODY_COLORS, BODY_IDS } from '../astro/bodies';
import { type Mat3, type Vec3, radecToVec } from '../astro/sky';
import { starColor } from '../astro/color';

const DEG = Math.PI / 180;
export const R_STARS = 1000;
const R_LINES = 995;
const R_BODIES = 990;
const R_MOON = 900;
const R_GROUND = 1200;

const pointVertex = /* glsl */ `
  attribute float aMag;
  attribute vec3 aColor;
  uniform float uScale;
  uniform float uMagLimit;
  uniform float uMaxSize;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float size = uScale * pow(10.0, 0.15 * (6.0 - aMag));
    float alpha = clamp(1.0 + (uMagLimit - aMag) * 1.5, 0.0, 1.0);
    // Below ~2.2px, dim rather than shrink so faint stars stay round and stable.
    float minSize = 2.4 * uScale / 1.3;
    if (size < minSize) { alpha *= size / minSize; size = minSize; }
    gl_PointSize = min(size, uMaxSize);
    vColor = aColor;
    vAlpha = alpha;
  }
`;

const pointFragment = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;
    float a = (exp(-r2 * 4.5) + exp(-r2 * 1.6) * 0.25) * vAlpha;
    // Premultiplied output with additive blending: correct over a transparent (AR) canvas.
    gl_FragColor = vec4(vColor * a, a);
  }
`;

function pointMaterial() {
  return new ShaderMaterial({
    vertexShader: pointVertex,
    fragmentShader: pointFragment,
    uniforms: {
      uScale: { value: 1 },
      uMagLimit: { value: 6.5 },
      uMaxSize: { value: 40 },
    },
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneFactor,
  });
}

const moonVertex = /* glsl */ `
  varying vec3 vNormal;
  void main() {
    vNormal = normal;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const moonFragment = /* glsl */ `
  uniform vec3 uLight;
  varying vec3 vNormal;
  // Cheap procedural maria so the disc doesn't look like a flat ball.
  float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
  float noise(vec3 p) {
    vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
    float n = mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
                  mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
    return n;
  }
  void main() {
    vec3 n = normalize(vNormal);
    float lit = smoothstep(-0.02, 0.06, dot(n, normalize(uLight)));
    float m = noise(n * 3.0) * 0.6 + noise(n * 7.0) * 0.4;
    vec3 albedo = mix(vec3(0.74, 0.74, 0.72), vec3(0.95, 0.94, 0.9), smoothstep(0.3, 0.7, m));
    vec3 col = albedo * lit + vec3(0.035, 0.04, 0.05); // + earthshine
    gl_FragColor = vec4(col, 1.0);
  }
`;

export interface SceneOptions {
  lines: boolean;
  ar: boolean;
  /** "Show on screen" view: ground made see-through so objects below the horizon are visible. */
  seeThroughGround: boolean;
}

export class SkyScene {
  readonly renderer: WebGLRenderer;
  readonly camera: PerspectiveCamera;
  readonly scene = new Scene();
  readonly skyGroup = new Group();

  private starMat = pointMaterial();
  private bodyMat = pointMaterial();
  private bodyGeom = new BufferGeometry();
  private lines: LineSegments;
  private highlightLines: LineSegments | null = null;
  private highlightId: string | null = null;
  readonly art: ConstellationArt;
  private moon: Mesh;
  private moonMat: ShaderMaterial;
  private groundMat: ShaderMaterial;
  private horizon: LineLoop;
  private bg = new Color();
  private dpr = 1;
  private moonRadiusDeg = 0.26;
  /** User multiplier on star sizes. */
  starScale = 1;

  constructor(
    canvas: HTMLCanvasElement,
    private catalog: Catalog,
    artEntries: ArtEntry[],
    baseUrl: string,
  ) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, premultipliedAlpha: true });
    this.camera = new PerspectiveCamera(60, 1, 0.1, 3000);
    this.skyGroup.matrixAutoUpdate = false;
    this.scene.add(this.skyGroup);
    this.art = new ConstellationArt(artEntries, baseUrl);
    this.skyGroup.add(this.art.group);

    // Stars
    const n = catalog.count;
    const pos = new Float32Array(n * 3);
    const mag = new Float32Array(n);
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const [x, y, z] = radecToVec(catalog.data[i * 4], catalog.data[i * 4 + 1]);
      pos.set([x * R_STARS, y * R_STARS, z * R_STARS], i * 3);
      mag[i] = catalog.data[i * 4 + 2];
      col.set(starColor(catalog.data[i * 4 + 3]), i * 3);
    }
    const starGeom = new BufferGeometry();
    starGeom.setAttribute('position', new BufferAttribute(pos, 3));
    starGeom.setAttribute('aMag', new BufferAttribute(mag, 1));
    starGeom.setAttribute('aColor', new BufferAttribute(col, 3));
    const stars = new Points(starGeom, this.starMat);
    stars.frustumCulled = false;
    stars.renderOrder = 2;
    this.skyGroup.add(stars);

    // Constellation stick figures
    const seg: number[] = [];
    for (const c of catalog.constellations) {
      for (const pl of c.lines) {
        for (let k = 0; k + 3 < pl.length; k += 2) {
          const a = radecToVec(pl[k] * DEG, pl[k + 1] * DEG);
          const b = radecToVec(pl[k + 2] * DEG, pl[k + 3] * DEG);
          seg.push(a[0] * R_LINES, a[1] * R_LINES, a[2] * R_LINES, b[0] * R_LINES, b[1] * R_LINES, b[2] * R_LINES);
        }
      }
    }
    const lineGeom = new BufferGeometry();
    lineGeom.setAttribute('position', new BufferAttribute(new Float32Array(seg), 3));
    this.lines = new LineSegments(
      lineGeom,
      new LineBasicMaterial({ color: 0x5b7fb8, transparent: true, opacity: 0.45, depthTest: false, depthWrite: false }),
    );
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 1;
    this.skyGroup.add(this.lines);

    // Sun and planets (Moon is drawn as a lit sphere instead)
    const nb = BODY_IDS.length;
    this.bodyGeom.setAttribute('position', new BufferAttribute(new Float32Array(nb * 3), 3));
    this.bodyGeom.setAttribute('aMag', new BufferAttribute(new Float32Array(nb).fill(99), 1));
    const bcol = new Float32Array(nb * 3);
    BODY_IDS.forEach((id, i) => bcol.set(BODY_COLORS[id], i * 3));
    this.bodyGeom.setAttribute('aColor', new BufferAttribute(bcol, 3));
    const bodies = new Points(this.bodyGeom, this.bodyMat);
    bodies.frustumCulled = false;
    bodies.renderOrder = 3;
    this.skyGroup.add(bodies);

    this.moonMat = new ShaderMaterial({
      vertexShader: moonVertex,
      fragmentShader: moonFragment,
      uniforms: { uLight: { value: new Vector3(1, 0, 0) } },
      depthTest: false,
      depthWrite: false,
    });
    this.moon = new Mesh(new SphereGeometry(1, 48, 24), this.moonMat);
    this.moon.renderOrder = 4;
    this.moon.frustumCulled = false;
    this.skyGroup.add(this.moon);

    // Ground: lower hemisphere, semi-transparent so below-horizon objects show faintly.
    const groundGeom = new SphereGeometry(R_GROUND, 48, 16, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2);
    groundGeom.rotateX(Math.PI / 2); // three's +Y up → our +Z up
    this.groundMat = new ShaderMaterial({
      vertexShader: /* glsl */ `
        varying float vAlt;
        void main() { vAlt = normalize(position).z; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; uniform float uOpacity; varying float vAlt;
        void main() { float t = smoothstep(0.0, -0.25, vAlt); gl_FragColor = vec4(uColor * (1.0 - 0.45 * t), uOpacity * (0.75 + 0.25 * t)); }`,
      uniforms: { uColor: { value: new Color(0x0d1a14) }, uOpacity: { value: 0.9 } },
      side: BackSide,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const ground = new Mesh(groundGeom, this.groundMat);
    ground.renderOrder = 10;
    ground.frustumCulled = false;
    this.scene.add(ground);

    const ring: number[] = [];
    for (let i = 0; i < 360; i++) ring.push(Math.sin(i * DEG) * R_GROUND, Math.cos(i * DEG) * R_GROUND, 0);
    const ringGeom = new BufferGeometry();
    ringGeom.setAttribute('position', new BufferAttribute(new Float32Array(ring), 3));
    this.horizon = new LineLoop(
      ringGeom,
      new LineBasicMaterial({ color: 0x6f8f86, transparent: true, opacity: 0.8, depthTest: false }),
    );
    this.horizon.renderOrder = 11;
    this.horizon.frustumCulled = false;
    this.scene.add(this.horizon);
  }

  setSize(width: number, height: number, dpr: number) {
    this.dpr = dpr;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  /** Vertical field of view in degrees. */
  setFov(vfov: number) {
    if (Math.abs(this.camera.fov - vfov) < 1e-4) return;
    this.camera.fov = vfov;
    this.camera.updateProjectionMatrix();
  }

  setEqToEnu(m: Mat3) {
    this.skyGroup.matrix.set(m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, 0, 0, 0, 1);
    this.skyGroup.matrixWorldNeedsUpdate = true;
  }

  setBodies(bodies: BodyState[]) {
    const pos = this.bodyGeom.getAttribute('position') as BufferAttribute;
    const mag = this.bodyGeom.getAttribute('aMag') as BufferAttribute;
    const sun = bodies.find((b) => b.id === 'Sun')!;
    const moon = bodies.find((b) => b.id === 'Moon')!;
    bodies.forEach((b) => {
      const i = BODY_IDS.indexOf(b.id);
      pos.setXYZ(i, b.dir[0] * R_BODIES, b.dir[1] * R_BODIES, b.dir[2] * R_BODIES);
      // Sun is drawn as a capped glow; Moon is hidden here and drawn as a sphere.
      mag.setX(i, b.id === 'Moon' ? 99 : b.id === 'Sun' ? -8 : b.mag);
    });
    pos.needsUpdate = true;
    mag.needsUpdate = true;

    // Moon sphere, lit from the Sun's true direction relative to the Moon.
    this.moon.position.set(moon.dir[0] * R_MOON, moon.dir[1] * R_MOON, moon.dir[2] * R_MOON);
    this.moonRadiusDeg = moon.radiusDeg;
    const light = new Vector3(...sun.dir).multiplyScalar(sun.dist).sub(new Vector3(...moon.dir).multiplyScalar(moon.dist));
    (this.moonMat.uniforms.uLight.value as Vector3).copy(light.normalize());
    this.moon.updateMatrix();
  }

  /**
   * @param sunAlt Sun altitude in degrees, used for the sky colour and star visibility.
   */
  setOptions(o: SceneOptions, sunAlt: number, magLimit: number) {
    this.lines.visible = o.lines;
    // Enlarge the Moon at wide fields of view so its phase is readable; true size when zoomed in.
    const moonBoost = Math.min(Math.max(this.camera.fov / 25, 1), 2.2);
    this.moon.scale.setScalar(Math.tan(this.moonRadiusDeg * moonBoost * DEG) * R_MOON);
    this.moon.updateMatrix();
    this.groundMat.uniforms.uOpacity.value = o.seeThroughGround ? 0.18 : o.ar ? 0.28 : 0.9;
    // Twilight: fade from night to a deep blue day sky (only when not showing the camera).
    const day = Math.min(Math.max((sunAlt + 12) / 14, 0), 1);
    const limit = o.ar ? magLimit : magLimit - day * (magLimit - 2.5);
    this.starMat.uniforms.uMagLimit.value = limit;
    this.bodyMat.uniforms.uMagLimit.value = 10;
    const zoom = Math.min(Math.max(Math.pow(60 / this.camera.fov, 0.45), 0.7), 2.5);
    const scale = this.dpr * 1.3 * zoom * this.starScale;
    this.starMat.uniforms.uScale.value = scale;
    this.bodyMat.uniforms.uScale.value = scale;
    this.starMat.uniforms.uMaxSize.value = 30 * this.dpr;
    this.bodyMat.uniforms.uMaxSize.value = 44 * this.dpr;
    if (o.ar) {
      this.renderer.setClearColor(0x000000, 0);
    } else {
      this.bg.setRGB(0.012, 0.016, 0.04, SRGBColorSpace).lerp(new Color().setRGB(0.12, 0.25, 0.45, SRGBColorSpace), day);
      this.renderer.setClearColor(this.bg, 1);
    }
  }

  /** Brightens one constellation's stick figure (the selected one). */
  setHighlight(id: string | null) {
    if (id === this.highlightId) return;
    this.highlightId = id;
    if (this.highlightLines) {
      this.skyGroup.remove(this.highlightLines);
      this.highlightLines.geometry.dispose();
      this.highlightLines = null;
    }
    const c = id ? this.catalog.constellationById.get(id) : undefined;
    if (!c) return;
    const seg: number[] = [];
    for (const pl of c.lines)
      for (let k = 0; k + 3 < pl.length; k += 2) {
        const a = radecToVec(pl[k] * DEG, pl[k + 1] * DEG);
        const b = radecToVec(pl[k + 2] * DEG, pl[k + 3] * DEG);
        seg.push(...a.map((x) => x * R_LINES), ...b.map((x) => x * R_LINES));
      }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(seg), 3));
    this.highlightLines = new LineSegments(
      g,
      new LineBasicMaterial({ color: 0xa8c8ff, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false }),
    );
    this.highlightLines.frustumCulled = false;
    this.highlightLines.renderOrder = 1;
    this.skyGroup.add(this.highlightLines);
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  /** EQJ unit vector → world (ENU) position on the star sphere. */
  eqToWorld(v: Vec3, out = new Vector3()): Vector3 {
    return out.set(v[0], v[1], v[2]).applyMatrix4(this.skyGroup.matrix).multiplyScalar(R_STARS);
  }

  private tmp = new Vector3();
  private viewMat = new Matrix4();

  /**
   * Projects a world direction to CSS pixels. `onScreen` means in front of the camera and
   * inside the viewport. `dx/dy` give the on-screen direction toward the point (for arrows),
   * valid even when it is behind the camera.
   */
  project(world: Vector3, cssW: number, cssH: number) {
    this.viewMat.copy(this.camera.matrixWorldInverse);
    const p = this.tmp.copy(world).applyMatrix4(this.viewMat);
    const behind = p.z >= 0;
    const dx = p.x;
    const dy = -p.y;
    p.applyMatrix4(this.camera.projectionMatrix);
    const x = (p.x * 0.5 + 0.5) * cssW;
    const y = (-p.y * 0.5 + 0.5) * cssH;
    const onScreen = !behind && x >= 0 && x <= cssW && y >= 0 && y <= cssH;
    return { x, y, behind, onScreen, dx, dy };
  }
}
