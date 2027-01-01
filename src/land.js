// 陸の水槽の環境（恐竜の森）。Blender で作った環境の glb（tools/export_env.py）を読み、材質を three.js 用に差し替える。
//
// 環境の glb は、Biotope3 の環境「恐竜の森」（MyApps/3DModel/DinoTank/DinoTank.blend）と同じノード名を持つ:
//   terrain 地面 / water 池の水面 / obstacle_* 通れない物（幹・大岩）/ backdrop 背面の写真 / glass_* ガラス / frame 黒枠 / tree_* fern_* 装飾
// 差し替える材質（名前で選ぶ。RealityKit 用の差し替え MyApps/3DModel/DinoTank/tools/patch_usdz.py と同じ役割）:
//   M_backdrop 照明に反応しない写真 / M_glass フレネルだけの薄い膜 / M_water 自前の池 / M_spray・Fern_*・Leaf_* 切り抜きの葉
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { TIME, TONE } from './water.js';

const DIR = new URL('../models/env/', import.meta.url).href;

/**
 * 陸の環境。寸法は、環境の glb の座標（+Y が上・手前のガラスが +Z・単位は環境の m）で書く。
 * scale: 水槽へ置くときの縮尺　ground: 地表の高さ（水槽の y ＝ 0 に合わせる）　pond: 池の水位
 * lamp・aim: 保温ランプの位置と、照らす先　leaf・ripple: 葉の法線の画像・さざ波の法線の画像
 */
export const LANDS = {
  dinotank: {
    file: 'dinotank.glb', scale: 0.25, ground: 0.8, pond: 0.62,
    lamp: [6.0, 7.75, -3.9], aim: [2.0, 0.8, 0.4],
    leaf: 'spray_normal.png', ripple: 'ripple_normal.png',
  },
  // 恐竜の谷: 配置・池・背景が自作の環境（MyApps/3DModel/DinoOwn/env）。lamp は日の光の来る向き（左の手前の上）に置く
  valley: {
    file: 'dinovalley.glb', scale: 0.25, ground: 0.8, pond: 0, // 池は無い（水位 0 ＝ 地面より下）
    lamp: [-6.5, 8.6, 1.5], aim: [0.5, 0.8, 0.0],
    leaf: 'spray_normal.png', ripple: 'ripple_normal.png',
  },
};

/** 明るさ（UI）で動かす値: 写真と池の映り込みの明るさ */
export const LAND_LIGHT = { value: 1 };

const GLASS_FRAG = /* glsl */ `
varying vec3 vW; varying vec3 vN;
void main() {
  // 正面からはほぼ素通し。斜めから見るほど、暗い部屋を映す薄い膜になる（Schlick のフレネル）
  float c = abs(dot(normalize(cameraPosition - vW), normalize(vN)));
  float f = pow(1.0 - c, 5.0);
  gl_FragColor = vec4(vec3(0.03, 0.036, 0.045), 0.012 + 0.3 * f);
  ${TONE}
}`;

const WORLD_VERT = /* glsl */ `
varying vec3 vW; varying vec3 vN; varying vec2 vUv;
void main() {
  vUv = uv;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

// 池の水面（照明に反応しない自前の水）。計算は環境の座標（uInv で世界 → 環境）で行う:
//   さざ波: 法線の画像 2 枚を、別の向き・速さで流して足す　映り込み: 視線を水面で反射させ、背面の写真との交点の色
//   フレネル: 見下ろすと底が透け、浅い角度ほど森が映る　水の色: 深さで決まる色と不透明度（water.png）　照り返し: 保温ランプ
const POND_FRAG = /* glsl */ `
uniform sampler2D tBase; uniform sampler2D tRipple; uniform sampler2D tBack;
uniform mat4 uInv; uniform vec4 uBackX; uniform vec4 uBackY; uniform float uBackZ; uniform vec3 uLamp; uniform float uTime; uniform float uGain;
varying vec3 vW; varying vec2 vUv;
vec3 ripple(vec2 xy, float scale, vec2 flow) {
  return texture2D(tRipple, xy * scale + flow * uTime).xyz * 2.0 - 1.0;
}
void main() {
  vec3 p = (uInv * vec4(vW, 1.0)).xyz;
  vec3 eye = (uInv * vec4(cameraPosition, 1.0)).xyz;
  vec3 view = normalize(p - eye);
  vec2 xy = vec2(p.x, -p.z);
  vec3 r = ripple(xy, 1.1, vec2(0.045, 0.028)) + ripple(xy, 1.9, vec2(-0.034, 0.051));
  vec3 n = normalize(vec3(r.x * 0.1, 1.0, -r.y * 0.1));
  float vn = dot(view, n);
  vec3 refl = view - 2.0 * vn * n;
  // 背面の写真（z ＝ uBackZ の面）との交点 → 写真の UV
  float t = (uBackZ - p.z) / min(refl.z, -0.02);
  vec3 hit = p + refl * t;
  vec2 uv = vec2(uBackX.z + (uBackX.w - uBackX.z) * clamp((hit.x - uBackX.x) / (uBackX.y - uBackX.x), 0.0, 1.0),
                 uBackY.z + (uBackY.w - uBackY.z) * clamp((hit.y - uBackY.x) / (uBackY.y - uBackY.x), 0.0, 1.0));
  vec3 reflection = texture2D(tBack, uv).rgb * vec3(0.50, 0.58, 0.62) * uGain;
  float fres = clamp(1.4 * (0.02 + 0.98 * pow(1.0 - abs(vn), 5.0)), 0.0, 0.75);
  vec4 base = texture2D(tBase, vUv);
  vec3 col = mix(base.rgb * uGain, reflection, fres);
  float spec = pow(max(dot(refl, normalize(uLamp - p)), 0.0), 300.0);
  col += vec3(1.0, 0.9, 0.72) * spec * 2.5 * uGain;
  gl_FragColor = vec4(col, clamp(max(base.a, fres) + spec, 0.0, 1.0));
  ${TONE}
}`;

let leafNormal = null;

/**
 * 環境を読み込む。返す値:
 *   group 環境（縮尺と高さを合わせ済み。水槽の座標に置ける）　spec LANDS の値
 *   terrain 地面のメッシュ　solids 通れない物（obstacle_*）のメッシュ　pondY 池の水位（水槽の座標）
 *   lamp・aim 保温ランプの位置と、照らす先（水槽の座標）
 */
export async function loadLand(id) {
  const spec = LANDS[id];
  const loader = new GLTFLoader();
  const tex = new THREE.TextureLoader();
  const [gltf, ripple, leaf] = await Promise.all([loader.loadAsync(DIR + spec.file), tex.loadAsync(DIR + spec.ripple), spec.leaf ? leafNormal ?? tex.loadAsync(DIR + spec.leaf) : null]);
  if (leaf) {
    leafNormal = leaf;
    leaf.flipY = false; // glb の UV に合わせる
    leaf.anisotropy = 8;
  }
  ripple.wrapS = ripple.wrapT = THREE.RepeatWrapping;
  const group = gltf.scene;
  const s = spec.scale;
  group.scale.setScalar(s);
  group.position.y = -spec.ground * s;
  group.updateMatrixWorld(true);
  const toTank = (v) => new THREE.Vector3(v[0] * s, (v[1] - spec.ground) * s, v[2] * s);

  // 背面の写真: 位置と UV の対応を、板の頂点から読む（池の映り込みに使う）
  const back = group.getObjectByName('backdrop');
  const bp = back.geometry.attributes.position, bu = back.geometry.attributes.uv;
  const lo = { x: Infinity, y: Infinity }, hi = { x: -Infinity, y: -Infinity };
  const uvAt = { x0: 0, x1: 0, y0: 0, y1: 0 };
  for (let i = 0; i < bp.count; i++) {
    const x = bp.getX(i), y = bp.getY(i);
    if (x < lo.x) { lo.x = x; uvAt.x0 = bu.getX(i); }
    if (x > hi.x) { hi.x = x; uvAt.x1 = bu.getX(i); }
    if (y < lo.y) { lo.y = y; uvAt.y0 = bu.getY(i); }
    if (y > hi.y) { hi.y = y; uvAt.y1 = bu.getY(i); }
  }
  const backMap = back.material.map;
  const pond = { uniforms: null };

  const seen = new Map();
  group.traverse((o) => {
    if (!o.isMesh) return;
    const old = o.material;
    let m = seen.get(old);
    if (!m) {
      m = convert(old);
      seen.set(old, m);
    }
    o.material = m;
    // 影: 地面・岩・小石は、恐竜の影を受ける。環境の物は影を落とさない（木と岩の影は、地面の画像に焼いてある）
    const name = old.name;
    o.receiveShadow = ['M_ground', 'M_rock', 'M_pebble'].includes(name);
    o.castShadow = false;
    if (name === 'M_glass') o.renderOrder = 6; // ガラスは、中の物と池の後に描く
    if (name === 'M_water') o.renderOrder = 4;
  });

  function convert(old) {
    const name = old.name;
    if (name === 'M_backdrop') {
      const m = new THREE.MeshBasicMaterial({ map: old.map, fog: false });
      m.onBeforeCompile = (sh) => {
        sh.uniforms.uLandGain = LAND_LIGHT;
        sh.fragmentShader = 'uniform float uLandGain;\n' + sh.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.rgb *= uLandGain;');
      };
      return m;
    }
    if (name === 'M_glass') {
      return new THREE.ShaderMaterial({ vertexShader: WORLD_VERT, fragmentShader: GLASS_FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    }
    if (name === 'M_water') {
      pond.uniforms = {
        tBase: { value: old.map }, tRipple: { value: ripple }, tBack: { value: backMap },
        uInv: { value: new THREE.Matrix4() },
        uBackX: { value: new THREE.Vector4(lo.x, hi.x, uvAt.x0, uvAt.x1) }, uBackY: { value: new THREE.Vector4(lo.y, hi.y, uvAt.y0, uvAt.y1) }, uBackZ: { value: bp.getZ(0) },
        uLamp: { value: new THREE.Vector3(...spec.lamp) }, uTime: TIME, uGain: LAND_LIGHT,
      };
      return new THREE.ShaderMaterial({ uniforms: pond.uniforms, vertexShader: WORLD_VERT, fragmentShader: POND_FRAG, transparent: true, depthWrite: false });
    }
    if (name === 'M_water_side') return new THREE.MeshBasicMaterial({ color: new THREE.Color(0.05, 0.065, 0.055), fog: false });
    if (name === 'M_bulb') return new THREE.MeshBasicMaterial({ color: new THREE.Color(3.0, 2.6, 2.0), fog: false }); // 1 を超える明るさ（後処理でにじむ）
    if (name === 'M_spray' || name.startsWith('Fern') || name.startsWith('Leaf')) {
      // 葉の板: 半透明にせず、切り抜く（深度を書く。影も切り抜きの形で落ちる）
      old.transparent = false;
      old.alphaTest = 0.4;
      old.depthWrite = true;
      old.metalness = 0;
      old.roughness = 0.9;
      old.side = name === 'M_spray' ? THREE.FrontSide : THREE.DoubleSide; // 針葉の板は、表と裏の 2 枚が張ってある
      if (name === 'M_spray') {
        old.normalMap = leaf;
        old.normalScale.setScalar(0.45);
      }
      if (old.map) old.map.anisotropy = 8;
      return old;
    }
    // そのほか（地面・岩・樹皮・枠ほか）: 暗い部屋の映り込みで黒く沈まないよう、金属感を抑える
    if (old.isMeshStandardMaterial) {
      old.metalness = Math.min(old.metalness, 0.3);
      if (old.map) old.map.anisotropy = 8;
    }
    return old;
  }

  const solids = [];
  group.traverse((o) => o.isMesh && o.name.startsWith('obstacle_') && solids.push(o));
  return {
    group, spec, terrain: group.getObjectByName('terrain'), solids,
    pondY: (spec.pond - spec.ground) * s, lamp: toTank(spec.lamp), aim: toTank(spec.aim),
    /** 水槽を置いた後に呼ぶ: 池のシェーダへ、世界 → 環境の座標の行列を渡す */
    place() {
      group.updateMatrixWorld(true);
      pond.uniforms?.uInv.value.copy(group.matrixWorld).invert();
    },
  };
}
