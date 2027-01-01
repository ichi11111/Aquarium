// 水の見え方: 水の中を通る長さでの減衰・鏡（水面の裏とガラスの内側）・水面・水中の粒・光の筋。
// 物はどれも水槽の座標（原点は砂の基準面の中心）に置く。
import * as THREE from 'three';

/** 毎フレーム進める時刻（水面・粒・光の筋・光の網目が読む） */
export const TIME = { value: 0 };
/** 照明の色・明るさ・位置（世界の座標）。Tank が書き込む */
export const WATER = { light: { value: new THREE.Color(1, 1, 1) }, bright: { value: 1 }, lamp: { value: new THREE.Vector3(0, 3, 0) } };

/** 水槽の置き場所（世界の座標）[m]: 砂の基準面の高さ・自分から手前のガラスまでの距離・砂の底の深さ */
export const PLACE = { y: 0.9, front: 0.85, base: -0.06 };

/** 水 1m あたりの吸収（赤・緑・青）。赤から先に消える */
const ABSORB = [0.6, 0.26, 0.1];

// ---- 水の減衰 ----
// three.js の霧の差し込み口を書き換え、「視線が水槽の水の中を通った長さ L」で色を弱める。
//   色 ← 色 × exp(−(吸収 ＋ 濁り) × L) ＋ 散乱の色 × (1 − 青の透過率)
// 霧の値の使い方: fogColor ＝ 散乱の色、fogNear ＝ 濁りの吸収、fogFar ＝ 水槽の寸法（幅 ＋ 奥行き × 256 ＋ 水位 × 65536。単位は 2cm。どの辺も 5.1m まで）
// fogFar が 100 未満の場面（壁紙の景色の描画）は、ふつうの霧（距離で色を混ぜる）として働く
THREE.ShaderChunk.fog_pars_vertex = '#ifdef USE_FOG\n\tvarying vec3 vAqView;\n#endif';
THREE.ShaderChunk.fog_vertex = '#ifdef USE_FOG\n\tvAqView = mvPosition.xyz;\n#endif';
THREE.ShaderChunk.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
uniform vec3 fogColor; uniform float fogNear; uniform float fogFar;
varying vec3 vAqView;
vec3 aqWater(vec3 col) {
  float dist = length(vAqView);
  if (fogFar < 100.0) return mix(col, fogColor, smoothstep(fogNear, fogFar, dist));
  float p = fogFar;
  float water = floor(p / 65536.0); p -= water * 65536.0;
  float depth = floor(p / 256.0);
  float width = p - depth * 256.0;
  vec3 bmin = vec3(-0.01 * width, ${(PLACE.y + PLACE.base).toFixed(4)}, ${(-PLACE.front).toFixed(4)} - 0.02 * depth);
  vec3 bmax = vec3(0.01 * width, ${PLACE.y.toFixed(4)} + 0.02 * water, ${(-PLACE.front).toFixed(4)});
  vec3 rd = transpose(mat3(viewMatrix)) * vAqView / dist;
  vec3 inv = 1.0 / rd;
  vec3 t0 = (bmin - cameraPosition) * inv, t1 = (bmax - cameraPosition) * inv;
  vec3 mn = min(t0, t1), mx = max(t0, t1);
  float tin = max(max(mn.x, mn.y), max(mn.z, 0.0));
  float tout = min(min(mx.x, mx.y), min(mx.z, dist));
  vec3 tr = exp(-(vec3(${ABSORB.join(', ')}) + fogNear) * max(0.0, tout - tin));
  return col * tr + fogColor * (1.0 - tr.b);
}
#endif`;
THREE.ShaderChunk.fog_fragment = '';
// トーンマッピングの前（光の量のまま）で減衰させる
THREE.ShaderChunk.tonemapping_fragment = '#ifdef USE_FOG\n\tgl_FragColor.rgb = aqWater(gl_FragColor.rgb);\n#endif\n' + THREE.ShaderChunk.tonemapping_fragment;

/** 水槽の寸法を fogFar の値にまとめる（2cm 単位の整数 3 つ。単精度で正確に表せる 24 ビットに収める） */
export const packTank = ({ w, d, water }) => Math.round(w * 50) + Math.round(d * 50) * 256 + Math.round(water * 50) * 65536;

const fogUniforms = () => THREE.UniformsUtils.clone(THREE.UniformsLib.fog);

/** 自前のシェーダの出口: トーンマッピングと色空間の変換（水の減衰は、各シェーダの中で掛ける） */
export const TONE = '#if defined( TONE_MAPPING )\n  gl_FragColor.rgb = toneMapping( gl_FragColor.rgb );\n#endif\n#include <colorspace_fragment>';

// ---- 鏡 ----
// 面の向こうへ折り返したカメラで場面をもう一度描き、その絵を面に貼る（平面の鏡像）。
// 水の中から見た水面とガラスは、浅い角度で全反射して鏡になる

const MIRRORS = new Set();
const _n = new THREE.Vector3(), _p = new THREE.Vector3(), _c = new THREE.Vector3(), _v = new THREE.Vector3(), _t = new THREE.Vector3();
const _rot = new THREE.Matrix4(), _plane = new THREE.Plane(), _clip = new THREE.Vector4(), _q = new THREE.Vector4();

export class Mirror extends THREE.Mesh {
  /** 面の法線はローカルの +Z（見る側）。material の uniforms.tMirror・uMirrorM・uOn を書き込む */
  constructor(geometry, material) {
    super(geometry, material);
    this.target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
    this.virtual = new THREE.PerspectiveCamera();
    material.uniforms.tMirror.value = this.target.texture;
    MIRRORS.add(this);
  }

  setSize(w, h) {
    this.target.setSize(w, h);
  }

  /** 見る側にカメラがあれば鏡像を描く。描いたら true */
  update(renderer, scene, camera) {
    const u = this.material.uniforms;
    _p.setFromMatrixPosition(this.matrixWorld);
    _c.setFromMatrixPosition(camera.matrixWorld);
    _rot.extractRotation(this.matrixWorld);
    _n.set(0, 0, 1).applyMatrix4(_rot);
    _v.subVectors(_p, _c);
    if (_v.dot(_n) > 0) return false; // カメラが面の裏にある
    const cam = this.virtual;
    // カメラの位置・注視点・上向きを、面で折り返す
    _v.reflect(_n).negate().add(_p);
    _rot.extractRotation(camera.matrixWorld);
    _t.set(0, 0, -1).applyMatrix4(_rot).add(_c);
    _t.subVectors(_p, _t).reflect(_n).negate().add(_p);
    cam.position.copy(_v);
    cam.up.set(0, 1, 0).applyMatrix4(_rot).reflect(_n);
    cam.lookAt(_t);
    cam.near = camera.near;
    cam.far = camera.far;
    cam.updateMatrixWorld();
    cam.projectionMatrix.copy(camera.projectionMatrix);
    // 面の上の点 → 鏡像の絵の座標
    u.uMirrorM.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse).multiply(this.matrixWorld);
    // 面より手前（鏡の裏側）の物を描かないよう、手前の切り取り面を鏡の面に合わせる
    _plane.setFromNormalAndCoplanarPoint(_n, _p).applyMatrix4(cam.matrixWorldInverse);
    _clip.set(_plane.normal.x, _plane.normal.y, _plane.normal.z, _plane.constant);
    const e = cam.projectionMatrix.elements;
    _q.set((Math.sign(_clip.x) + e[8]) / e[0], (Math.sign(_clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    _clip.multiplyScalar(2 / _clip.dot(_q));
    e[2] = _clip.x;
    e[6] = _clip.y;
    e[10] = _clip.z + 1 - 0.002;
    e[14] = _clip.w;

    const shown = [];
    for (const m of MIRRORS) {
      shown.push(m.visible);
      m.visible = false;
    }
    const before = { target: renderer.getRenderTarget(), xr: renderer.xr.enabled, shadow: renderer.shadowMap.autoUpdate };
    renderer.xr.enabled = false;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(scene, cam);
    renderer.setRenderTarget(before.target);
    renderer.xr.enabled = before.xr;
    renderer.shadowMap.autoUpdate = before.shadow;
    let i = 0;
    for (const m of MIRRORS) m.visible = shown[i++];
    u.uOn.value = 1;
    return true;
  }

  dispose() {
    MIRRORS.delete(this);
    this.target.dispose();
  }
}

const MIRROR_VERT = /* glsl */ `
uniform mat4 uMirrorM;
varying vec4 vM; varying vec3 vW; varying vec3 vN; varying vec2 vL;
#include <fog_pars_vertex>
void main() {
  vM = uMirrorM * vec4(position, 1.0);
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  vN = normalize(mat3(modelMatrix) * vec3(0.0, 0.0, 1.0));
  vL = position.xy;
  vec4 mvPosition = viewMatrix * w;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

// さざ波の傾き: 向きと波長の違う 4 つの波の和
const RIPPLE = /* glsl */ `
vec2 ripple(vec2 p, float t) {
  vec2 g = vec2(0.0);
  for (int i = 0; i < 4; i++) {
    float a = 1.7 * float(i) + 0.6;
    vec2 dir = vec2(cos(a), sin(a));
    g += dir * cos(dot(p, dir) * (31.0 + 19.0 * float(i)) + t * (1.1 + 0.3 * float(i)) + a) * (0.3 - 0.05 * float(i));
  }
  return g;
}`;

// 水面。下から: 浅い角度は鏡（水槽の中が映る）、真上に近い角度（スネルの窓）は暗い部屋と照明。上から: 照明の映り込みだけの薄い膜
const SURFACE_FRAG = /* glsl */ `
uniform sampler2D tMirror; uniform float uOn; uniform float uTime;
uniform vec3 uLamp; uniform vec3 uLight; uniform float uBright; uniform vec2 uHalf;
varying vec4 vM; varying vec3 vW; varying vec3 vN; varying vec2 vL;
#include <fog_pars_fragment>
${RIPPLE}
void main() {
  vec3 v = normalize(cameraPosition - vW);
  vec2 g = ripple(vL, uTime);
  vec3 toLamp = normalize(uLamp - vW);
  vec3 lamp = uLight * uBright;
  // ガラスとの境目の明るい線
  float edge = smoothstep(0.006, 0.0, min(uHalf.x - abs(vL.x), uHalf.y - abs(vL.y)));
  vec3 col; float alpha;
  if (v.y < 0.0) {
    float graze = 1.0 - abs(v.y);
    vec4 uv = vM;
    uv.xy += g * 0.02 * uv.w;
    vec3 refl = mix(vec3(0.004, 0.009, 0.022) * uBright, texture2DProj(tMirror, uv).rgb, uOn);
    float mirror = smoothstep(0.2, 0.32, graze);
    vec3 up = normalize(-v + vec3(g.x, 0.0, g.y) * 0.5);
    vec3 window = vec3(0.004, 0.006, 0.022) + lamp * (0.5 * pow(max(dot(up, toLamp), 0.0), 28.0) + 6.0 * pow(max(dot(up, toLamp), 0.0), 600.0));
    col = refl * vec3(0.62, 0.68, 0.8) * mirror + window * (1.0 - mirror) + vec3(0.003, 0.006, 0.03) * mirror * uBright;
    col += vec3(0.5, 0.56, 0.8) * edge * 0.25 * uBright;
    alpha = 1.0;
  } else {
    vec3 n = normalize(vec3(g.x * 0.5, 1.0, g.y * 0.5));
    float f = 0.02 + 0.98 * pow(1.0 - max(dot(v, n), 0.0), 5.0);
    float glint = pow(max(dot(reflect(-v, n), toLamp), 0.0), 240.0);
    col = vec3(0.003, 0.004, 0.012) * f + lamp * glint * 2.5 + vec3(0.5, 0.56, 0.8) * edge * 0.12 * uBright;
    alpha = clamp(0.6 * f + glint + 0.3 * edge, 0.0, 1.0);
  }
  gl_FragColor = vec4(col, alpha);
  #ifdef USE_FOG
    gl_FragColor.rgb = aqWater(col / max(alpha, 1e-4)) * alpha;
  #endif
  ${TONE}
}`;

// ガラス 1 枚。水の側（内側）から浅い角度で見ると全反射して鏡になる。外から見ると、ほぼ透明な薄い色
const PANE_FRAG = /* glsl */ `
uniform sampler2D tMirror; uniform float uOn;
varying vec4 vM; varying vec3 vW; varying vec3 vN; varying vec2 vL;
#include <fog_pars_fragment>
void main() {
  vec3 v = normalize(cameraPosition - vW);
  float c = dot(v, normalize(vN));
  vec3 col; float alpha;
  if (c > 0.0) {
    // 水の中を通って内側の面を見ている。面の法線から 48.6° より浅い向きは全反射
    float tir = smoothstep(0.7, 0.6, c) * uOn;
    col = texture2DProj(tMirror, vM).rgb * vec3(0.8, 0.88, 0.9);
    alpha = tir * 0.97;
    #ifdef USE_FOG
      col = aqWater(col);
    #endif
    col *= alpha;
  } else {
    float f = 0.04 + 0.96 * pow(1.0 + c, 5.0);
    col = vec3(0.004, 0.007, 0.008) * f;
    alpha = 0.03 + 0.5 * f;
  }
  gl_FragColor = vec4(col, alpha);
  ${TONE}
}`;

// 鏡の面は、色に透明度を掛けた値を足す（色 ＋ 奥 ×（1 − 透明度））
const PREMULTIPLIED = { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor };

function mirrorUniforms(more = {}) {
  return { ...fogUniforms(), tMirror: { value: null }, uMirrorM: { value: new THREE.Matrix4() }, uOn: { value: 0 }, ...more };
}

/** 水面の板（幅 w・奥行き d）。表（ローカルの +Z）を下へ向けて置く */
export function makeSurface(w, d) {
  const mat = new THREE.ShaderMaterial({
    uniforms: mirrorUniforms({ uTime: TIME, uLamp: WATER.lamp, uLight: WATER.light, uBright: WATER.bright, uHalf: { value: new THREE.Vector2(w / 2, d / 2) } }),
    vertexShader: MIRROR_VERT, fragmentShader: SURFACE_FRAG, side: THREE.DoubleSide, fog: true, ...PREMULTIPLIED,
  });
  const m = new Mirror(new THREE.PlaneGeometry(w, d), mat);
  m.rotation.x = Math.PI / 2;
  m.renderOrder = 2;
  return m;
}

/** ガラス 1 枚（幅 w・高さ h）。表（ローカルの +Z）を水槽の内側へ向けて置く */
export function makePane(w, h) {
  const mat = new THREE.ShaderMaterial({
    uniforms: mirrorUniforms(), vertexShader: MIRROR_VERT, fragmentShader: PANE_FRAG, side: THREE.DoubleSide, fog: true, ...PREMULTIPLIED,
  });
  const m = new Mirror(new THREE.PlaneGeometry(w, h), mat);
  m.renderOrder = 3;
  return m;
}

let dotTexture = null;
function softDot() {
  if (dotTexture) return dotTexture;
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 32, 32);
  dotTexture = new THREE.CanvasTexture(c);
  return dotTexture;
}

/**
 * 水中の粒（浮遊物）。n 個を水の中へばらまき、頂点シェーダでゆっくり流す。
 * 流れは +X 向きで、端を出た粒は反対の端から戻る。照明の円すいの中ほど明るい
 */
export function makeDust(w, d, water, n) {
  const pos = new Float32Array(n * 3);
  const seed = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    pos.set([(Math.random() - 0.5) * w, 0.03 + Math.random() * (water - 0.05), (Math.random() - 0.5) * (d - 0.02)], i * 3);
    seed.set([Math.random(), Math.random(), Math.random()], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('seed', new THREE.BufferAttribute(seed, 3));
  const mat = new THREE.PointsMaterial({ map: softDot(), size: 0.0022, sizeAttenuation: true, transparent: true, opacity: 0.55, depthWrite: false });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uAqTime = TIME;
    sh.uniforms.uAqW = { value: w - 0.02 };
    sh.uniforms.uAqLight = WATER.light;
    sh.uniforms.uAqBright = WATER.bright;
    sh.vertexShader = 'attribute vec3 seed;\nuniform float uAqTime; uniform float uAqW; varying float vAqLit;\n' + sh.vertexShader
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        transformed.x = mod(transformed.x + uAqTime * 0.004 * (0.4 + seed.x) + 0.5 * uAqW, uAqW) - 0.5 * uAqW;
        transformed.y += 0.008 * sin(uAqTime * 0.31 + seed.y * 6.283);
        transformed.z += 0.006 * cos(uAqTime * 0.23 + seed.z * 6.283);
        vAqLit = (1.0 - 0.75 * smoothstep(0.15, 0.5, abs(transformed.x) / uAqW)) * (0.4 + 1.2 * seed.y * seed.y);`)
      .replace('gl_PointSize = size;', 'gl_PointSize = size * (0.5 + seed.z);');
    sh.fragmentShader = 'uniform vec3 uAqLight; uniform float uAqBright; varying float vAqLit;\n' + sh.fragmentShader
      .replace('#include <color_fragment>', '#include <color_fragment>\n\tdiffuseColor.rgb *= uAqLight * uAqBright * vAqLit;');
  };
  mat.customProgramCacheKey = () => 'aq-dust2';
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 1;
  return points;
}

const SHAFT_VERT = /* glsl */ `
attribute vec2 seed;
uniform float uTime;
varying vec2 vUv; varying float vK; varying vec3 vW; varying vec3 vN;
void main() {
  vUv = uv;
  vec3 p = position;
  p.x += (1.0 - uv.y) * 0.03 * sin(uTime * 0.17 + seed.x * 6.283);
  vK = seed.y * (0.55 + 0.45 * sin(uTime * 0.43 + seed.x * 12.57));
  vec4 w = modelMatrix * vec4(p, 1.0);
  vW = w.xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const SHAFT_FRAG = /* glsl */ `
uniform vec3 uLight; uniform float uBright;
varying vec2 vUv; varying float vK; varying vec3 vW; varying vec3 vN;
void main() {
  float across = sin(3.14159 * vUv.x);
  float y = clamp(vUv.y, 0.0, 1.0); // 補間の誤差で負になると pow が NaN を返す
  float down = pow(y, 1.3) * smoothstep(0.0, 0.25, y);
  float facing = abs(dot(normalize(cameraPosition - vW), vN));
  float a = across * across * down * vK * facing * facing * uBright;
  gl_FragColor = vec4(uLight * vec3(0.55, 0.7, 1.0) * a, 1.0);
  ${TONE}
}`;

/**
 * 光の筋。照明（水槽の座標 lamp）から放射状に、水面から砂へ下りる細長い板を n 枚並べる（加算で重ねる）。
 * 照明の真下ほど明るく、端ほど弱い
 */
export function makeShafts(w, d, water, n, lamp) {
  const pos = [], uv = [], seed = [], idx = [];
  for (let i = 0; i < n; i++) {
    const x = (Math.random() - 0.5) * w * 0.86;
    const z = (Math.random() - 0.5) * d * 0.7;
    // 照明から水面の点 (x, water, z) を通って砂まで伸ばす
    const k = water / Math.max(0.2, lamp.y - water);
    const bx = x + (x - lamp.x) * k, bz = z + (z - lamp.z) * k;
    const top = 0.012 + Math.random() * 0.022 * (w / 1.2);
    const bot = top * (1.5 + Math.random());
    const near = 1 - Math.min(1, Math.hypot(x - lamp.x, z - lamp.z) / (0.6 * w));
    const s = [Math.random(), (0.012 + Math.random() * 0.03) * (0.25 + 0.75 * near)];
    const j = pos.length / 3;
    pos.push(x - top, water, z, x + top, water, z, bx - bot, 0.0, bz, bx + bot, 0.0, bz);
    uv.push(0, 1, 1, 1, 0, 0, 1, 0);
    seed.push(...s, ...s, ...s, ...s);
    idx.push(j, j + 2, j + 1, j + 1, j + 2, j + 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('seed', new THREE.Float32BufferAttribute(seed, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    uniforms: { uTime: TIME, uLight: WATER.light, uBright: WATER.bright },
    vertexShader: SHAFT_VERT, fragmentShader: SHAFT_FRAG,
    side: THREE.DoubleSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  mesh.renderOrder = 1;
  return mesh;
}
