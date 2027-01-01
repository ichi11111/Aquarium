// 水槽（ガラス・黒枠・水面・砂・壁紙・照明・置く物）を設定から組み立てる。
// 座標: 原点は砂の基準面（y = 0）の中心。+Y が上、+Z が手前（見る側）。単位は m。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { TANKS, ITEMS, BACKDROPS, LIGHTS, DUSTS } from './catalog.js';
import { TIME, WATER, PLACE, packTank, makeSurface, makePane, makeDust, makeShafts } from './water.js';
import { gradientTexture, sceneTexture } from './backdrop.js';
import { loadLand, LAND_LIGHT } from './land.js';

export { TIME };

const KIT = new URL('../kit/', import.meta.url).href;
const OWN = new URL('../models/', import.meta.url).href; // 自作の置く物（models/objects/。catalog.js の ITEMS の own: true）
const loader = new GLTFLoader();
const glbCache = new Map();
const HEIGHTS = new Map(); // 置く物の id → 高さの表

const CAUSTIC = { value: 0.5 };
const LAND = { key: 4.2, front: 0.3, hemi: 0.7 }; // 陸の水槽の光の強さ（保温ランプ・手前からの光・部屋の光）
const HALF = { value: 0.6 }; // 水槽の幅の半分 [m]（光の網目を、照明から遠い左右の端で弱める）

/** 小物の glb を読む（同じ物は 1 回だけ）。own が true なら自作の物（models/）、false なら小物キット（kit/）。返すのは元のシーンで、置くときは clone する */
function loadGlb(path, own = false) {
  let p = glbCache.get(path);
  if (!p) {
    p = loader.loadAsync((own ? OWN : KIT) + path).then((g) => {
      g.scene.userData.heights = heightGrid(g.scene);
      const id = path.slice(8, -4);
      HEIGHTS.set(id, g.scene.userData.heights);
      // 表面の粒（珊瑚ほか）と揺れ（海藻・水草・イソギンチャク）。水草は表に値が無くても少し揺らす
      const meta = ITEMS.find((x) => x.id === id);
      const sway = meta?.sway ?? (meta?.group === '水草' ? 0.012 : 0);
      const top = new THREE.Box3().setFromObject(g.scene).max.y;
      g.scene.traverse((o) => o.isMesh && [].concat(o.material).forEach((m) => {
        addCaustics(m);
        if (meta?.detail || sway > 0) addDetail(m, { ...meta?.detail, sway, top });
      }));
      return g.scene;
    });
    glbCache.set(path, p);
  }
  return p;
}

const GRID = 20; // 高さの表の分割数（1 辺）

/**
 * モデルを真上から見た高さの表を作る（魚の当たり判定に使う）。
 * 頂点を GRID × GRID の升目へ振り分け、升目ごとにいちばん高い頂点の高さを残す。頂点の無い升目は −1
 */
function heightGrid(scene) {
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  const h = new Float32Array(GRID * GRID).fill(-1);
  const v = new THREE.Vector3();
  const cell = (t, min, len) => Math.min(GRID - 1, Math.max(0, Math.floor(((t - min) / len) * GRID)));
  scene.traverse((o) => {
    if (!o.isMesh) return;
    const p = o.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld);
      const k = cell(v.z, box.min.z, size.z) * GRID + cell(v.x, box.min.x, size.x);
      h[k] = Math.max(h[k], v.y);
    }
  });
  // 大きな三角形の内側で頂点が入らなかった升目を、まわりの高さで埋める
  const src = h.slice();
  for (let z = 1; z < GRID - 1; z++) {
    for (let x = 1; x < GRID - 1; x++) {
      const k = z * GRID + x;
      if (src[k] >= 0) continue;
      const near = [src[k - 1], src[k + 1], src[k - GRID], src[k + GRID]].filter((t) => t >= 0);
      if (near.length >= 3) h[k] = near.reduce((a, b) => a + b, 0) / near.length;
    }
  }
  return { h, minX: box.min.x, minZ: box.min.z, sizeX: size.x, sizeZ: size.z, top: box.max.y };
}

/** 高さの表から、点 (x, z) の高さを引く。表の外と頂点の無い升目は −1 */
function heightAt(g, x, z) {
  const ix = Math.floor(((x - g.minX) / g.sizeX) * GRID);
  const iz = Math.floor(((z - g.minZ) / g.sizeZ) * GRID);
  return ix < 0 || iz < 0 || ix >= GRID || iz >= GRID ? -1 : g.h[iz * GRID + ix];
}

const CAUSTIC_GLSL = /* glsl */ `
uniform float uAqTime; uniform float uAqK; uniform float uAqHalf;
varying vec3 vAqP;
// 水面のゆらぎを通った光の網目。向きの違う 3 つの波の「節の線」を、互いにゆがめながら重ねる。線の交点ほど明るい
float aqNet(vec2 p, float t) {
  float s = 0.0;
  for (int i = 0; i < 3; i++) {
    float a = 2.094 * float(i) + 0.4;
    p += 0.35 * vec2(sin(p.y * 1.3 + t * 0.7 + a), cos(p.x * 1.1 - t * 0.6 + a));
    float l = 1.0 - abs(sin(dot(p, vec2(cos(a), sin(a))) * 2.4 + t * 0.5));
    s += l * l * l * l;
  }
  return s * s * 0.25;
}
`;

/** 材質に光の網目を足す（上を向いた面ほど明るい） */
export function addCaustics(mat) {
  if (!mat || mat.userData.aq) return;
  mat.userData.aq = true;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uAqTime = TIME;
    sh.uniforms.uAqK = CAUSTIC;
    sh.uniforms.uAqHalf = HALF;
    sh.vertexShader = 'varying vec3 vAqP;\n' + sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\nvAqP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = CAUSTIC_GLSL + sh.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
      {
        float up = max(0.0, dot(normal, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz)));
        float k = aqNet(vAqP.xz * 17.0, uAqTime) * 0.6 + aqNet(vAqP.xz * 31.0 + 3.0, uAqTime * 1.4) * 0.4;
        float lit = 1.0 - 0.75 * smoothstep(0.3, 1.0, abs(vAqP.x) / uAqHalf);
        totalEmissiveRadiance += diffuseColor.rgb * k * uAqK * up * up * lit;
      }`,
    );
  };
  mat.customProgramCacheKey = () => 'aq-caustic2';
  mat.needsUpdate = true;
}

let detailTex = null;

/**
 * 表面の粒の画像（珊瑚の莢: ふちが盛り上がり、中央がくぼむ粒を敷き詰めたもの）。RGB ＝ 接空間の法線、A ＝ 高さ。端がつながる
 */
function detailTexture() {
  if (detailTex) return detailTex;
  const N = 256, C = 12; // 画素の数・粒の数（どちらも 1 辺）
  let seed = 20270101;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const pts = [];
  for (let j = 0; j < C; j++) for (let i = 0; i < C; i++) pts.push((i + 0.5 * (j % 2) + 0.5 + (rnd() - 0.5) * 0.6) / C, (j + 0.5 + (rnd() - 0.5) * 0.6) / C);
  const h = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let best = 9;
      for (let k = 0; k < pts.length; k += 2) {
        let dx = Math.abs(x / N - pts[k]), dy = Math.abs(y / N - pts[k + 1]);
        if (dx > 0.5) dx = 1 - dx;
        if (dy > 0.5) dy = 1 - dy;
        const d = dx * dx + dy * dy;
        if (d < best) best = d;
      }
      const d = Math.sqrt(best) * C; // 粒の中心からの距離 [粒の間隔]
      h[y * N + x] = Math.exp(-(((d - 0.3) / 0.13) ** 2)) - 0.7 * Math.exp(-((d / 0.14) ** 2));
    }
  }
  const px = new Uint8Array(N * N * 4);
  const at = (x, y) => h[((y + N) % N) * N + ((x + N) % N)];
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const gx = (at(x + 1, y) - at(x - 1, y)) * 1.6, gy = (at(x, y + 1) - at(x, y - 1)) * 1.6;
      const l = Math.hypot(gx, gy, 1), i = (y * N + x) * 4;
      px[i] = 127.5 - (gx / l) * 127.5;
      px[i + 1] = 127.5 - (gy / l) * 127.5;
      px[i + 2] = 127.5 + (1 / l) * 127.5;
      px[i + 3] = ((h[y * N + x] + 0.7) / 1.7) * 255;
    }
  }
  detailTex = new THREE.DataTexture(px, N, N, THREE.RGBAFormat);
  detailTex.wrapS = detailTex.wrapT = THREE.RepeatWrapping;
  detailTex.magFilter = THREE.LinearFilter;
  detailTex.minFilter = THREE.LinearMipmapLinearFilter;
  detailTex.generateMipmaps = true;
  detailTex.anisotropy = 4;
  detailTex.needsUpdate = true;
  return detailTex;
}

/**
 * 置く物の材質へ、表面の粒と揺れを足す（光の網目の差し込みの上に重ねる）。
 * 粒: 物の座標の 3 方向から粒の画像を貼り（面の向きで混ぜる）、法線と色の明暗を変える。UV を使わないため、枝分かれした形にも貼れる
 * 揺れ: 頂点を、高さ ÷ top の 1.6 乗に比例して左右へ動かす（根元は動かない。影は揺れない）
 * size: 画像 1 枚の長さ [m]　bump: 凹凸の強さ　tint: 明暗の強さ　sway: 先端の揺れ幅 [m]　top: 物の高さ [m]
 */
function addDetail(mat, { size = 0.03, bump = 0, tint = 0, sway = 0, top = 1 }) {
  if (mat.userData.aqDetail) return;
  mat.userData.aqDetail = true;
  const base = mat.onBeforeCompile;
  const uniforms = {
    uAqDetail: { value: detailTexture() },
    uAqDet: { value: new THREE.Vector3(1 / size, bump, tint) },
    uAqSway: { value: new THREE.Vector2(sway, Math.max(top, 0.01)) },
  };
  mat.onBeforeCompile = (sh) => {
    base(sh);
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = 'varying vec3 vAqO;\nvarying vec3 vAqON;\nuniform vec2 uAqSway;\nuniform float uAqTime;\n' + sh.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      vAqO = position;
      vAqON = normal;
      {
        float w = pow(clamp(position.y / uAqSway.y, 0.0, 1.0), 1.6) * uAqSway.x;
        float ph = uAqTime * 0.9 + position.x * 9.0 + position.z * 7.0 - position.y * 3.0;
        transformed.x += w * (sin(ph) + 0.4 * sin(ph * 2.3 + 1.7));
        transformed.z += w * 0.6 * cos(ph * 0.8 + 0.6);
      }`,
    );
    sh.fragmentShader = 'uniform sampler2D uAqDetail;\nuniform vec3 uAqDet;\nuniform mat3 normalMatrix;\nvarying vec3 vAqO;\nvarying vec3 vAqON;\n' + sh.fragmentShader.replace(
      '#include <normal_fragment_maps>',
      `#include <normal_fragment_maps>
      if (uAqDet.y > 0.0) {
        vec3 aqN = normalize(vAqON);
        vec3 aqW = pow(abs(aqN), vec3(4.0));
        aqW /= aqW.x + aqW.y + aqW.z;
        vec3 aqQ = vAqO * uAqDet.x;
        vec4 aqX = texture2D(uAqDetail, aqQ.zy), aqY = texture2D(uAqDetail, aqQ.xz), aqZ = texture2D(uAqDetail, aqQ.xy);
        // 法線の画像の xy は、高さの勾配の逆向き。貼った面の 2 軸へ戻して、物の座標での法線のずれにする
        vec3 aqD = aqW.x * vec3(0.0, aqX.y * 2.0 - 1.0, aqX.x * 2.0 - 1.0) + aqW.y * vec3(aqY.x * 2.0 - 1.0, 0.0, aqY.y * 2.0 - 1.0) + aqW.z * vec3(aqZ.xy * 2.0 - 1.0, 0.0);
        normal = normalize(normal + normalMatrix * aqD * uAqDet.y);
        float aqH = aqW.x * aqX.a + aqW.y * aqY.a + aqW.z * aqZ.a;
        diffuseColor.rgb *= 1.0 + uAqDet.z * (aqH - 0.45) * 2.0;
      }`,
    );
  };
  mat.customProgramCacheKey = () => 'aq-caustic2-detail';
  mat.needsUpdate = true;
}

const SAND_BASE = PLACE.base; // 砂の底（ガラスの底板の上面）[m]
const SAND_STEP = 0.004; // 砂の面の格子の間隔 [m]（幅 1.8m まで。それより広い水槽は幅に比例して粗くする）
const FLOOR_STEP = 0.01; // 砂の高さの表の間隔 [m]
const LANDS_READY = new Map(); // 陸の環境の id → { land, floor, obstacles }（読み込みが済んだもの）

/**
 * 陸の環境を読み込み、地面の高さの表と、通れない物の表を作る（水槽の座標。環境を水槽へ入れる前に計算する）。
 * 地面の高さの表: 地形のメッシュ（格子）の頂点を、格子の升目へ写す
 */
async function readyLand(id, dims) {
  if (LANDS_READY.has(id)) return LANDS_READY.get(id);
  const land = await loadLand(id);
  const p = land.terrain.geometry.attributes.position;
  // 格子の分割数: 頂点の x・z の値の種類を数える（見積もりで決めると、升目がずれて高さが狂う）
  const xs = new Set(), zs = new Set();
  for (let i = 0; i < p.count; i++) {
    xs.add(Math.round(p.getX(i) * 1000));
    zs.add(Math.round(p.getZ(i) * 1000));
  }
  const nx = xs.size, nz = zs.size;
  const sx = dims.w / (nx - 1), sz = dims.d / (nz - 1);
  const g = new Float32Array(nx * nz).fill(NaN);
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).applyMatrix4(land.terrain.matrixWorld);
    const ix = Math.round((v.x + dims.w / 2) / sx), iz = Math.round((v.z + dims.d / 2) / sz);
    if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) continue;
    const k = iz * nx + ix;
    g[k] = Number.isNaN(g[k]) ? v.y : Math.max(g[k], v.y);
  }
  let holes = 0;
  for (let k = 0; k < g.length; k++) if (Number.isNaN(g[k])) { g[k] = k > 0 ? g[k - 1] : 0; holes++; }
  // 通れない物（幹・大岩）: 真上から見た形だけを使う（高さによらず通れない柱として扱う）
  const obstacles = land.solids.map((o) => ({ x: 0, y: 0, z: 0, cos: 1, sin: 0, s: 1, g: heightGrid(o), column: true }));
  const out = { land, floor: { g, nx, nz, sx, sz }, obstacles, holes };
  LANDS_READY.set(id, out);
  return out;
}

function hash2(ix, iz) {
  let n = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

/** 値ノイズ（0〜1）。格子点の乱数をなめらかに補間する */
function noise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), e = hash2(ix + 1, iz + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + e) * u * v;
}

/** 細かさの違う値ノイズ 4 枚の和（0〜1） */
function fbm(x, z) {
  let s = 0, amp = 0.5, f = 1;
  for (let i = 0; i < 4; i++) {
    s += amp * noise(x * f + i * 17.3, z * f - i * 9.1);
    f *= 2.07;
    amp *= 0.5;
  }
  return s / 0.9375;
}

/**
 * 砂の面の高さ [m]（基準面 y = 0 からの差）。hs は水槽の高さ ÷ 0.8m。
 * 奥へ盛る傾斜（手前 0 → 奥 ＋11cm × hs）＋ 大きなうねり（±2.5cm × hs）＋ 小さなうねり（±8mm × hs）＋ 粒のむら（±2mm）
 */
export function sandHeight(x, z, d, hs) {
  const t = Math.min(1, Math.max(0, 0.5 - z / d));
  const wx = x + 0.06 * (noise(z * 4 + 11, x * 4) - 0.5);
  const wz = z + 0.06 * (noise(x * 4 - 7, z * 4 + 3) - 0.5);
  return hs * (0.11 * t ** 1.35 + 0.05 * (fbm(wx * 3.2 + 2, wz * 3.2) - 0.5) + 0.016 * (fbm(wx * 11 + 5, wz * 11 - 4) - 0.5)) + 0.004 * (fbm(x * 42, z * 42 + 9) - 0.5);
}

const _corner = new THREE.Vector3(), _eye = new THREE.Vector3(), _normal = new THREE.Vector3();

export class Tank {
  /** この中に水槽の物をすべて入れる。魚もここへ入れる */
  group = new THREE.Group();
  dims = TANKS[1];
  /** 魚が避ける物: { x, y, z, cos, sin, s: 倍率, g: 高さの表 } */
  obstacles = [];
  /** 置いた物のオブジェクト（設定の items と同じ順） */
  itemObjects = [];
  /** 砂の面のいちばん高い所 [m] */
  sandTop = 0.04;
  /** 陸の水槽（恐竜の森）の環境（land.js の loadLand の値）。水の水槽は null */
  land = null;
  #landObstacles = [];
  /** 鏡（水面の裏・ガラス 4 枚の内側） */
  mirrors = [];
  /** 水の減衰の値（water.js の差し込み口が読む。color 散乱の色・near 濁りの吸収・far 水槽の寸法） */
  fog = new THREE.Fog(0x000000, 0, packTank(TANKS[1]));

  #renderer;
  #shell = new THREE.Group();
  #sand = new THREE.Group();
  #items = new THREE.Group();
  #effects = new THREE.Group();
  #backdrop = null;
  #backdropImage = null;
  #floor = null;
  #mirrorSize = [512, 512];
  // 照明: 真上やや左からのスポット（影あり）・左を青く照らすスポット・手前からの弱い青・空と床の色
  #key = new THREE.SpotLight(0xffffff, 4.2, 0, 0.62, 1, 0);
  #rim = new THREE.SpotLight(0xffffff, 0.8, 0, 0.5, 1, 0);
  #front = new THREE.DirectionalLight(0xffffff, 0.25);
  #hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, 0.15);
  #select = new THREE.BoxHelper(new THREE.Object3D(), 0x4fb3d9);
  #built = {};

  constructor(renderer) {
    this.#renderer = renderer;
    const sh = this.#key.shadow;
    sh.mapSize.set(2048, 2048);
    sh.radius = 10;
    sh.blurSamples = 20;
    sh.bias = -0.0005;
    this.#key.castShadow = true;
    this.#hemi.color.setRGB(0.2, 0.26, 0.8);
    this.#hemi.groundColor.setRGB(0.02, 0.02, 0.04);
    this.#select.visible = false;
    this.#select.material.fog = false;
    // 光の向きは「位置 → 的」。的を水槽の中へ入れて、水槽を動かしても向きが変わらないようにする
    this.group.add(this.#shell, this.#sand, this.#items, this.#effects, this.#hemi, this.#key, this.#key.target, this.#rim, this.#rim.target, this.#front, this.#front.target, this.#select);
  }

  /** 設定を反映する。変わった部分だけ作り直す */
  async apply(state) {
    const b = this.#built;
    const resized = b.size !== state.size;
    if (resized) {
      this.dims = TANKS.find((t) => t.id === state.size);
      await this.#setLand(this.dims.land);
      if (!this.land) {
        this.#buildFloor();
        this.#buildShell();
      }
      this.#aimLights();
      b.sand = b.backdrop = b.dust = b.shafts = null;
    }
    if (!this.land) {
      if (b.sand !== state.sand) await this.#buildSand(state.sand);
      if (b.backdrop !== state.backdrop) await this.#buildBackdrop(state.backdrop);
      if (b.dust !== state.dust || b.shafts !== state.shafts) this.#buildEffects(state);
    }
    this.#light(state);
    // 置く物は、水槽の大きさが変わったときと最初だけ並べ直す（増減は setItems を直接呼ぶ）
    if (resized) await this.setItems(state.items);
    Object.assign(b, { size: state.size, sand: state.sand, backdrop: state.backdrop, dust: state.dust, shafts: state.shafts });
  }

  /**
   * 陸の水槽（恐竜の森）との切り替え。陸: ガラス・砂・壁紙・水の効果を外し、環境の glb を置く（ガラス・枠・背景は環境が持つ）。
   * 地面の高さの表と、通れない物（幹・大岩）は、環境から作ったものを使う
   */
  async #setLand(id) {
    if (this.land) this.group.remove(this.land.group);
    this.land = null;
    this.#landObstacles = [];
    this.#sand.visible = this.#effects.visible = !id;
    if (!id) return;
    const { w, d } = this.dims;
    const ready = await readyLand(id, this.dims);
    for (const m of this.mirrors) m.dispose();
    this.mirrors = [];
    this.#clear(this.#shell);
    this.#clear(this.#sand);
    this.#clear(this.#effects);
    await this.#buildBackdrop('none');
    this.land = ready.land;
    this.#floor = ready.floor;
    this.#landObstacles = ready.obstacles;
    this.group.position.set(0, PLACE.y, -(PLACE.front + d / 2));
    this.group.add(this.land.group);
    this.group.updateMatrixWorld(true);
    this.land.place();
    HALF.value = w / 2;
  }

  /** 砂の高さの表（FLOOR_STEP の格子）を作る。魚の床と置く物の高さは、この表から引く */
  #buildFloor() {
    const { w, d, h } = this.dims;
    const nx = Math.ceil(w / FLOOR_STEP) + 1, nz = Math.ceil(d / FLOOR_STEP) + 1;
    const g = new Float32Array(nx * nz);
    for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) g[iz * nx + ix] = sandHeight(-w / 2 + ix * FLOOR_STEP, -d / 2 + iz * FLOOR_STEP, d, h / 0.8);
    this.#floor = { g, nx, nz, sx: FLOOR_STEP, sz: FLOOR_STEP };
  }

  /** 砂の面の高さ [m]（魚の床・置く物の高さに使う） */
  floorAt(x, z) {
    const { g, nx, nz, sx, sz } = this.#floor;
    const fx = Math.min(nx - 1.001, Math.max(0, (x + this.dims.w / 2) / sx));
    const fz = Math.min(nz - 1.001, Math.max(0, (z + this.dims.d / 2) / sz));
    const ix = Math.floor(fx), iz = Math.floor(fz);
    const u = fx - ix, v = fz - iz, k = iz * nx + ix;
    return (g[k] * (1 - u) + g[k + 1] * u) * (1 - v) + (g[k + nx] * (1 - u) + g[k + nx + 1] * u) * v;
  }

  #clear(g) {
    for (const o of [...g.children]) {
      g.remove(o);
      o.traverse?.((m) => m.geometry?.dispose());
    }
  }

  /** ガラス 4 枚・四隅の小口・上下の黒枠・水面・水位の線 */
  #buildShell() {
    const { w, d, h, water } = this.dims;
    for (const m of this.mirrors) m.dispose();
    this.mirrors = [];
    this.#clear(this.#shell);
    // 置き場所: 手前のガラスが、自分から PLACE.front の距離
    this.group.position.set(0, PLACE.y, -(PLACE.front + d / 2));
    this.group.updateMatrixWorld(true);
    const add = (geo, mat, x, y, z, order = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.renderOrder = order;
      this.#shell.add(m);
      return m;
    };
    const k = Math.max(w / 1.8, h / 0.8); // 水槽の大きさの比（180cm 水槽が 1）
    const gh = h - SAND_BASE; // ガラスの高さ（底板の上面から上端まで）
    const gy = (h + SAND_BASE) / 2;

    // 水面（鏡）
    const surface = makeSurface(w, d);
    surface.position.y = water;
    surface.userData.surface = true;
    this.#shell.add(surface);
    this.mirrors.push(surface);
    // ガラス（内側が鏡）: 左・右・奥・手前
    for (const [pw, x, z, ry] of [[d, -w / 2, 0, Math.PI / 2], [d, w / 2, 0, -Math.PI / 2], [w, 0, -d / 2, 0], [w, 0, d / 2, Math.PI]]) {
      const m = makePane(pw, gh);
      m.position.set(x, gy, z);
      m.rotation.y = ry;
      m.userData.half = [pw / 2, gh / 2];
      this.#shell.add(m);
      this.mirrors.push(m);
    }
    for (const m of this.mirrors) m.setSize(...this.#mirrorSize);

    // ガラスの小口（切り口の暗い青緑）: 四隅の縦の柱
    const t = 0.01 * k;
    const edge = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.02, 0.06, 0.05), fog: false });
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(new THREE.BoxGeometry(t, gh, t), edge, sx * (w + t) / 2, gy, sz * (d + t) / 2);

    // 黒枠: 上はガラスの上端に載る縁、下は底板ごと覆う台座
    const black = new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 0.6, fog: false });
    const q = 0.024 * k;
    for (const sz of [-1, 1]) add(new THREE.BoxGeometry(w + 2 * q, 0.04 * k, q), black, 0, h + 0.02 * k, sz * (d + q) / 2);
    for (const sx of [-1, 1]) add(new THREE.BoxGeometry(q, 0.04 * k, d), black, sx * (w + q) / 2, h + 0.02 * k, 0);
    add(new THREE.BoxGeometry(w + 2 * q, 0.03 * k, d + 2 * q), black, 0, SAND_BASE - 0.015 * k, 0);

    // 水位の線: ガラスの内側に付く水の縁
    const line = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.35, 0.4, 0.55), transparent: true, opacity: 0.16, depthWrite: false, fog: false, side: THREE.DoubleSide });
    for (const sz of [-1, 1]) add(new THREE.PlaneGeometry(w, 0.002), line, 0, water, sz * (d / 2 - 0.001), 4);
    for (const sx of [-1, 1]) add(new THREE.PlaneGeometry(d, 0.002), line, sx * (w / 2 - 0.001), water, 0, 4).rotation.y = Math.PI / 2;
  }

  /** 照明の位置と、影を落とす範囲を水槽の大きさに合わせる */
  #aimLights() {
    const { w, h } = this.dims;
    const k = Math.max(w / 1.8, h / 0.8);
    if (this.land) {
      // 陸: 主の光は保温ランプ（地面に焼いた光と同じ位置・向き）。広い角度で水槽の全体を照らし、恐竜の影を落とす
      this.#key.position.copy(this.land.lamp);
      this.#key.target.position.copy(this.land.aim);
      this.#key.angle = 1.1;
      this.#key.shadow.radius = 4;
      this.#key.shadow.camera.near = 0.3;
      this.#key.shadow.camera.far = 6;
      this.#front.position.set(-0.4, 0.8, 1);
      this.#front.target.position.set(0, 0, 0);
      return;
    }
    this.#key.angle = 0.62;
    this.#key.shadow.radius = 10;
    this.#key.position.set(-0.45, 1.55, -0.2).multiplyScalar(k);
    this.#key.target.position.set(0.05, 0, 0.1).multiplyScalar(k);
    this.#key.shadow.camera.near = 0.7 * k;
    this.#key.shadow.camera.far = 2.1 * k;
    this.#rim.position.set(-0.55, 1.6, -0.1).multiplyScalar(k);
    this.#rim.target.position.set(-0.5, 0, 0).multiplyScalar(k);
    this.#front.position.set(0.3, 0.2, 1);
    this.#front.target.position.set(0, 0, 0);
    WATER.lamp.value.copy(this.#key.position).add(this.group.position);
    HALF.value = w / 2;
  }

  /** 砂: 高さの関数 sandHeight から作る面（上）と、ガラス越しに見える断面（まわり） */
  async #buildSand(id) {
    const { w, d, h } = this.dims;
    const hs = h / 0.8;
    const src = await loadGlb(`objects/${id}.glb`);
    this.#clear(this.#sand);
    const repeat = (m) => {
      for (const k of ['map', 'normalMap', 'roughnessMap']) {
        const t = m[k];
        if (t) {
          t.wrapS = t.wrapT = THREE.RepeatWrapping;
          t.anisotropy = 16;
          t.needsUpdate = true;
        }
      }
      return m;
    };
    const topMat = repeat(src.getObjectByName('top').material.clone());
    topMat.vertexColors = true;
    topMat.color.multiplyScalar(0.72); // 照明の真下で白く飛ばない明るさ
    topMat.userData.aq = false;
    addCaustics(topMat);
    // 断面: 砂の中へしみ込んだ光で、上の縁ほど明るい
    const sideMat = repeat(src.getObjectByName('side').material.clone());
    sideMat.onBeforeCompile = (sh) => {
      sh.vertexShader = 'varying float vAqY;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvAqY = position.y;');
      sh.fragmentShader = 'varying float vAqY;\n' + sh.fragmentShader.replace('#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * (0.06 + 0.3 * smoothstep(${SAND_BASE.toFixed(3)}, ${(SAND_BASE + 0.16).toFixed(3)}, vAqY));`);
    };
    sideMat.customProgramCacheKey = () => 'aq-sand-side';

    // 上の面。UV はキットのタイルと同じ縮尺（模様 1 枚 ＝ 10cm）
    const sw = w - 0.002, sd = d - 0.002;
    const step = SAND_STEP * Math.max(1, w / 1.8);
    const nx = Math.round(sw / step), nz = Math.round(sd / step);
    const top = new THREE.PlaneGeometry(sw, sd, nx, nz);
    top.rotateX(-Math.PI / 2);
    const p = top.attributes.position;
    const ys = new Float32Array(p.count);
    let max = -1;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i);
      ys[i] = sandHeight(x, z, d, hs);
      max = Math.max(max, ys[i]);
      p.setY(i, ys[i]);
      top.attributes.uv.setXY(i, x / 0.1, z / 0.1);
    }
    this.sandTop = max;
    // 頂点の色: まわり 3cm の平均より低い所（くぼみ）を暗く、高い所（尾根）を少し明るくする
    const cols = nx + 1, rows = nz + 1, r = Math.round(0.03 / step);
    const blurX = new Float32Array(p.count), blur = new Float32Array(p.count);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        let s = 0;
        for (let o = -r; o <= r; o++) s += ys[j * cols + Math.min(cols - 1, Math.max(0, i + o))];
        blurX[j * cols + i] = s / (2 * r + 1);
      }
    }
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        let s = 0;
        for (let o = -r; o <= r; o++) s += blurX[Math.min(rows - 1, Math.max(0, j + o)) * cols + i];
        blur[j * cols + i] = s / (2 * r + 1);
      }
    }
    const color = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) color.fill(THREE.MathUtils.clamp(1 + (ys[i] - blur[i]) * 30, 0.7, 1.08), i * 3, i * 3 + 3);
    top.setAttribute('color', new THREE.BufferAttribute(color, 3));
    top.computeVertexNormals();
    const topMesh = new THREE.Mesh(top, topMat);
    topMesh.receiveShadow = true;
    this.#sand.add(topMesh);

    // 断面。4 辺を 1 周する帯で、上の端を砂の面の高さに合わせる。UV はキットの縮尺（横 32cm・縦 8cm で模様 1 枚）
    const pos = [], uv = [], nrm = [], idx = [];
    let run = 0;
    const edge = (x0, z0, x1, z1, n, ox, oz) => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      for (let i = 0; i <= n; i++) {
        const x = x0 + ((x1 - x0) * i) / n, z = z0 + ((z1 - z0) * i) / n;
        const y = sandHeight(x, z, d, hs);
        const u = (run + (len * i) / n) / 0.32;
        const k = pos.length / 3;
        pos.push(x, SAND_BASE, z, x, y, z);
        uv.push(u, 0, u, (y - SAND_BASE) / 0.08);
        nrm.push(ox, 0, oz, ox, 0, oz);
        if (i < n) idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
      }
      run += len;
    };
    const hw = sw / 2, hd = sd / 2;
    edge(-hw, hd, hw, hd, nx, 0, 1); // 手前
    edge(hw, hd, hw, -hd, nz, 1, 0); // 右
    edge(hw, -hd, -hw, -hd, nx, 0, -1); // 奥
    edge(-hw, -hd, -hw, hd, nz, -1, 0); // 左
    const side = new THREE.BufferGeometry();
    side.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    side.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    side.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    side.setIndex(idx);
    this.#sand.add(new THREE.Mesh(side, sideMat));
  }

  /** 壁紙。景色の壁紙は backdrop.js が別の場面を描画して画像にする */
  async #buildBackdrop(id) {
    const { w, d, h } = this.dims;
    if (this.#backdrop) {
      this.group.remove(this.#backdrop);
      this.#backdrop.geometry.dispose();
      this.#backdropImage.dispose();
      this.#backdrop = null;
    }
    const b = BACKDROPS.find((x) => x.id === id);
    if (!b?.top && !b?.scene) return;
    const bh = h - SAND_BASE;
    this.#backdropImage = b.scene ? await sceneTexture(this.#renderer, b.scene, w / bh, loadGlb) : gradientTexture(b);
    this.#backdrop = new THREE.Mesh(new THREE.PlaneGeometry(w, bh), new THREE.MeshBasicMaterial({ map: this.#backdropImage.texture }));
    this.#backdrop.position.set(0, (h + SAND_BASE) / 2, -d / 2 - 0.004);
    this.group.add(this.#backdrop);
  }

  /** 水中の粒と光の筋 */
  #buildEffects(state) {
    const { w, d, water } = this.dims;
    this.#clear(this.#effects);
    const n = Math.round(DUSTS.find((x) => x.id === state.dust).n * w * d * water);
    if (n > 0) this.#effects.add(makeDust(w, d, water, n));
    if (state.shafts === 'on') this.#effects.add(makeShafts(w, d, water, Math.round(10 + w * 10), this.#key.position));
  }

  /** 照明の色と明るさ、水の減衰（吸収と散乱）を設定に合わせる */
  #light(state) {
    const l = LIGHTS.find((x) => x.id === state.light);
    const c = new THREE.Color().setRGB(...l.color, THREE.SRGBColorSpace);
    const bright = state.bright;
    this.#key.castShadow = state.shadow === 'on';
    if (this.land) {
      // 陸: 暖かい色の保温ランプ ＋ 部屋からの弱い光（上は白、下は地面の照り返し）。水の効果は無し
      this.#key.color.setRGB(1.0, 0.88, 0.7).multiply(c);
      this.#key.intensity = LAND.key * bright;
      this.#rim.intensity = 0;
      this.#front.color.setRGB(0.8, 0.9, 1).multiply(c);
      this.#front.intensity = LAND.front * bright;
      this.#hemi.color.setRGB(0.85, 0.92, 1).multiply(c);
      this.#hemi.groundColor.setRGB(0.5, 0.42, 0.3);
      this.#hemi.intensity = LAND.hemi * bright;
      CAUSTIC.value = 0;
      LAND_LIGHT.value = 0.25 + 0.75 * bright;
      return;
    }
    this.#hemi.color.setRGB(0.2, 0.26, 0.8);
    this.#hemi.groundColor.setRGB(0.02, 0.02, 0.04);
    this.#key.color.setRGB(0.86, 0.9, 1).multiply(c);
    this.#rim.color.setRGB(0.55, 0.62, 1).multiply(c);
    this.#front.color.setRGB(0.25, 0.32, 1).multiply(c);
    this.#key.intensity = 4.2 * bright;
    this.#rim.intensity = 0.8 * bright;
    this.#front.intensity = 0.25 * bright;
    this.#hemi.intensity = 0.15 * bright;
    CAUSTIC.value = 0.5 * bright;
    // 澄んだ水の散乱の色 → 濁りの色（照明ごとの水の色）
    const murk = new THREE.Color().setRGB(...l.water, THREE.SRGBColorSpace).lerp(new THREE.Color(0.5, 0.62, 0.62), 0.6).multiplyScalar(0.16);
    this.fog.color.setRGB(0.0015, 0.003, 0.014).lerp(murk, Math.min(1, state.murk)).multiplyScalar(bright);
    this.fog.near = 0.9 * state.murk;
    this.fog.far = packTank(this.dims);
    WATER.light.value.copy(this.#key.color);
    WATER.bright.value = bright;
    this.#backdrop?.material.color.setScalar(0.25 + 0.75 * bright);
  }

  /** 鏡像の絵の大きさ [画素] */
  setMirrorSize(w, h) {
    this.#mirrorSize = [w, h];
    for (const m of this.mirrors) m.setSize(w, h);
  }

  /** 鏡を使わない表示（VR）へ切り替える。鏡の面は、水の色だけになる */
  mirrorsOff() {
    for (const m of this.mirrors) m.material.uniforms.uOn.value = 0;
  }

  /** 鏡像を描き直す（毎フレーム、場面を描く前に呼ぶ）。全反射する角度で見えている面だけを描く */
  updateMirrors(renderer, scene, camera) {
    _eye.setFromMatrixPosition(camera.matrixWorld);
    for (const m of this.mirrors) {
      if (m.userData.half) {
        // ガラス: 四隅と中央のどれかを、法線から 45° より浅い角度で見ているときだけ
        _normal.set(0, 0, 1).transformDirection(m.matrixWorld);
        const [hx, hy] = m.userData.half;
        let min = 1;
        for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0]]) {
          _corner.set(sx * hx, sy * hy, 0).applyMatrix4(m.matrixWorld);
          min = Math.min(min, _corner.subVectors(_eye, _corner).normalize().dot(_normal));
        }
        if (min > 0.7) continue;
      }
      m.update(renderer, scene, camera);
    }
  }

  /** 置く物を並べ直す */
  async setItems(list) {
    const sources = await Promise.all(list.map((it) => loadGlb(`objects/${it.id}.glb`, !!ITEMS.find((x) => x.id === it.id)?.own)));
    this.#clear(this.#items);
    this.itemObjects = [];
    this.obstacles = [];
    list.forEach((it, i) => {
      const src = sources[i];
      const o = src.clone();
      const solid = !!ITEMS.find((x) => x.id === it.id)?.solid;
      this.clampItem(it);
      o.position.set(it.x, this.#itemY(it), it.z);
      o.rotation.y = it.yaw;
      o.scale.setScalar(it.s);
      o.userData.index = i;
      // 影: 石・流木は落とすのも受けるのも、水草は落とすだけ（薄い葉は受けると縞が出る）
      o.traverse((m) => {
        if (!m.isMesh) return;
        m.castShadow = true;
        m.receiveShadow = solid;
      });
      this.#items.add(o);
      this.itemObjects.push(o);
      const g = src.userData.heights;
      if (solid) this.obstacles.push({ x: it.x, y: o.position.y, z: it.z, cos: Math.cos(it.yaw), sin: Math.sin(it.yaw), s: it.s, g });
    });
    this.obstacles.push(...this.#landObstacles); // 陸の水槽: 環境の幹・大岩
  }

  /** 置く物の高さ: その場所の砂の面から 6mm 沈める */
  #itemY(it) {
    return this.floorAt(it.x, it.z) - 0.006;
  }

  /** 置いた物の位置を、水槽の中に収める（物の半径の 7 割がガラスの内側に入る所まで） */
  clampItem(it) {
    const { w, d } = this.dims;
    const g = HEIGHTS.get(it.id);
    const r = Math.min(g ? 0.35 * Math.min(g.sizeX, g.sizeZ) * it.s : 0.02, 0.4 * d);
    it.x = THREE.MathUtils.clamp(it.x, -w / 2 + r, w / 2 - r);
    it.z = THREE.MathUtils.clamp(it.z, -d / 2 + r, d / 2 - r);
  }

  /** 置いた物 1 つの位置・向き・大きさを、作り直さずに動かす（ドラッグ中） */
  moveItem(i, it) {
    const o = this.itemObjects[i];
    if (!o) return;
    o.position.set(it.x, this.#itemY(it), it.z);
    o.rotation.y = it.yaw;
    o.scale.setScalar(it.s);
    this.select(i);
  }

  /** 選んだ物に枠を出す。i が -1 なら消す */
  select(i) {
    const o = this.itemObjects[i];
    this.#select.visible = !!o;
    if (o) {
      o.updateMatrixWorld(true); // 動かした直後は子の行列が古いので、先に更新する
      this.#select.setFromObject(o);
      // BoxHelper は世界の座標で作るので、水槽の座標へ戻す
      this.#select.geometry.applyMatrix4(new THREE.Matrix4().copy(this.group.matrixWorld).invert());
    }
  }

  /**
   * 点 p（水槽の座標）が、壁・砂・水面・置いた物にどれだけ近いかを返す。
   * 返す値: 余白を取ったうえでの入り込みの深さ [m]。0 なら当たらない。
   * margin は左右と前後の余白、marginY は上下の余白（省くと margin × 0.6）
   */
  penetration(p, margin, marginY = margin * 0.6) {
    const { w, d, water } = this.dims;
    let pen = Math.max(0, Math.abs(p.x) - (w / 2 - margin), Math.abs(p.z) - (d / 2 - margin), marginY - (p.y - this.floorAt(p.x, p.z)), p.y - (water - marginY));
    if (this.land) {
      // 陸: 池（地面が水位より低い所）には入らない
      const low = Math.min(this.floorAt(p.x, p.z), this.floorAt(p.x - margin, p.z), this.floorAt(p.x + margin, p.z), this.floorAt(p.x, p.z - margin), this.floorAt(p.x, p.z + margin));
      if (low < this.land.pondY) pen = Math.max(pen, margin + this.land.pondY - low);
    }
    for (const o of this.obstacles) {
      const g = o.g;
      if (!o.column && p.y > o.y + g.top * o.s + marginY) continue;
      // 物の座標へ直す（位置を引き、向きを戻し、倍率で割る）
      const dx = p.x - o.x;
      const dz = p.z - o.z;
      const lx = (o.cos * dx - o.sin * dz) / o.s;
      const lz = (o.sin * dx + o.cos * dz) / o.s;
      const m = margin / o.s;
      if (lx < g.minX - m || lx > g.minX + g.sizeX + m || lz < g.minZ - m || lz > g.minZ + g.sizeZ + m) continue;
      // 余白の分だけ前後左右にずらした点も調べ、いちばん高い所を採る
      const top = Math.max(heightAt(g, lx, lz), heightAt(g, lx - m, lz), heightAt(g, lx + m, lz), heightAt(g, lx, lz - m), heightAt(g, lx, lz + m));
      if (top >= 0) pen = Math.max(pen, o.column ? Math.max(margin, 0.02) : o.y + top * o.s + marginY - p.y);
    }
    return Math.max(0, pen);
  }

  /** 点 p が、置いた物から margin（上下は marginY）の内側にあるか（ガラス・砂・水面は数えない） */
  blocked(p, margin, marginY = margin * 0.6) {
    for (const o of this.obstacles) {
      const g = o.g;
      if (!o.column && p.y > o.y + g.top * o.s + marginY) continue;
      const dx = p.x - o.x;
      const dz = p.z - o.z;
      const lx = (o.cos * dx - o.sin * dz) / o.s;
      const lz = (o.sin * dx + o.cos * dz) / o.s;
      const m = margin / o.s;
      if (lx < g.minX - m || lx > g.minX + g.sizeX + m || lz < g.minZ - m || lz > g.minZ + g.sizeZ + m) continue;
      const top = Math.max(heightAt(g, lx, lz), heightAt(g, lx - m, lz), heightAt(g, lx + m, lz), heightAt(g, lx, lz - m), heightAt(g, lx, lz + m));
      if (top >= 0 && (o.column || o.y + top * o.s + marginY > p.y)) return true;
    }
    return false;
  }
}
