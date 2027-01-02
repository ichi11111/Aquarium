// 骨とクリップで動くモデル（自作の生き物）。魚キットの個体（FishActor）と同じ使い方ができる個体を作る。
//
//   魚キットの魚 … 骨なし。頂点シェーダが、渡した速さと旋回から体を曲げる
//   このファイル  … glb の骨のアニメ（クリップ）を再生し、その上に「旋回で体を曲げる・傾ける」を足す
//
// School から見た使い方は魚キットと同じ:
//   actor.object / actor.length / actor.p.cruise / actor.setMotion(動き, 状態) / actor.drive = { speed, turnRate } / actor.update(dt) / actor.currentSpeed
//
// glb は tools/export_glb.py で、Blender のモデルから書き出す。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { addCaustics } from './tank.js';

const MODEL_DIR = new URL('../models/', import.meta.url).href;

/**
 * 骨とクリップで動く種。
 * ja: 名前　typicalCm: 標準の体長 [cm]　cruise: 標準の体長での巡航速度 [m/s]
 * yaw: モデルの進む向きを +Z へ合わせる回転 [rad]（0 なら、モデルの頭が +Z）
 * fps・clips: アニメ 1 本の中の、クリップごとのフレームの範囲（省くと、アニメ全体を 1 つのクリップとして使う）
 *   idle 定位・休息 / swim 遊泳 / flee 逃避 / chase 追跡 / bite 噛みつき
 * spine: 旋回のとき曲げる骨（頭の側から）　bend: 曲げる角度の合計の上限 [rad]　roll: 傾ける角度の上限 [rad]
 * pitch: 進む向きの上下の角度（仰角）の上限 [rad]（省くと 0.6。体の大きい種・殻のある種は小さくして、水平に近い姿勢で泳がせる）
 * gait: true なら、クリップ 1 本が歩き・泳ぎの動き。再生の速さを進む速さに比例させ、止まると動きも止まる
 * thin: 光が透ける薄い部位（材質の名前 → 透ける割合）。裏から当たる主の照明の光を足す（下の addThin）
 * feet: 歩く種（恐竜）の、接地する足の骨。あれば walker.js の Walker が動かす（足が地面を滑らない歩行。CLAUDE.md 5-11）
 *   gaits: 歩行のクリップ（walk 歩き / run 逃避 / hunt 追跡）　chain: 足を固定するために回す脚の骨の本数　turnRadius: 旋回の半径の下限 [体長]
 * ripple: 骨もクリップも無いモデルの歩きを、頂点シェーダで作る設定（下の addRipple）
 *   waves: 体長に入る波の数　amp: 体の縁の上下の振れ幅 [体長]　stride: 波 1 周期で進む距離 [体長]
 */
export const RIGS = {
  // シーラカンス: MyApps/3DModel/Coelacanth/Coelacanth.blend（クリップの範囲は Coelacanth_clips.json）
  coelacanth: {
    ja: 'シーラカンス', typicalCm: 60, cruise: 0.14, yaw: 0, fps: 30, // 実物は 150〜180cm。水槽に入る若い個体の大きさを標準にする
    clips: { idle: [0, 120], swim: [126, 186], flee: [192, 216], chase: [318, 342], bite: [348, 384] },
    spine: ['s1', 's2', 's3', 's4', 's5'], bend: 0.45, roll: 0.25, pitch: 0.35,
    thin: { Fins: 0.3 },
  },
  // アノマロカリス: MyApps/3DModel/AnomalocarisRealistic/Anomalocaris.blend（クリップの範囲は Anomalocaris_clips.json）
  anomalocaris: {
    ja: 'アノマロカリス', typicalCm: 40, cruise: 0.14, yaw: 0, fps: 30,
    clips: { idle: [0, 120], swim: [126, 204], flee: [210, 250], chase: [358, 418], bite: [424, 490] },
    spine: ['spine1', 'spine2', 'spine3', 'tail'], bend: 0.3, roll: 0.3, pitch: 0.25,
    thin: { lobe: 0.45, gill: 0.3 },
  },
  // オウムガイ: USDZ/Animal/Nautilus_Chamber.usdz（Sketchfab「Nautilus Chamber」kenchoo 作。CC BY-NC 4.0）
  // 殻が +X、触手が −X のモデル。殻の側へ進む（実物と同じ、後ろ向きの遊泳）
  nautilus: {
    ja: 'オウムガイ', typicalCm: 20, cruise: 0.04, yaw: -Math.PI / 2,
    spine: [], bend: 0, roll: 0.08, pitch: 0.2,
  },
  // オパビニア: MyApps/3DModel/OpabiniaRealistic/Opabinia.blend（クリップの範囲は Opabinia_clips.json。walk を swim と読み替える）
  opabinia: {
    ja: 'オパビニア', typicalCm: 30, cruise: 0.1, yaw: 0, fps: 30,
    clips: { idle: [0, 120], swim: [126, 198], flee: [204, 240], chase: [342, 402], bite: [408, 474] },
    spine: ['spine1', 'spine2', 'spine3', 'tail'], bend: 0.25, roll: 0.25, pitch: 0.25,
    thin: { lobe: 0.45, gill: 0.3 },
    mouthDown: 0.22, // 口の位置を、体の中心線から下へ（吻の先。体長に対する割合）
  },
  // アンモナイト: USDZ/Animal/Ammonite.usdz（Sketchfab「Ammonite」Emil van Dam 作。CC BY 4.0）
  // 殻の側へ進む（オウムガイと同じ、後ろ向きの遊泳）
  ammonite: {
    ja: 'アンモナイト', typicalCm: 16, cruise: 0.04, yaw: -Math.PI / 2,
    spine: [], bend: 0, roll: 0.08, pitch: 0.2,
  },
  // サンヨウチュウ: USDZ/Animal/Eoredlichia_intermedia.usdz（Sketchfab「Eoredlichia intermedia」Oxford University Museum of Natural History 作。CC BY-NC 4.0）
  // 骨もクリップも無い。頭が −Z のモデル
  trilobite: {
    ja: 'サンヨウチュウ', typicalCm: 12, cruise: 0.03, yaw: Math.PI,
    ripple: { waves: 2.5, amp: 0.012, stride: 0.3 },
    spine: [], bend: 0, roll: 0,
  },
  // ハルキゲニア: USDZ/Animal/Hallucigenia_Cambrian_Animal.usdz（Sketchfab「Hallucigenia Cambrian Animal」huykhoi2407 作。CC BY 4.0）
  // 頭が −X のモデル。クリップ 1 本が歩きの動き
  hallucigenia: {
    ja: 'ハルキゲニア', typicalCm: 8, cruise: 0.008, yaw: Math.PI / 2, gait: true,
    spine: [], bend: 0, roll: 0,
  },
  // アンプレクトベルア: USDZ/Animal/Amplectobelua_symbrachiata.usdz（泳ぎのクリップ 1 本・1.8 秒。頭は +Z）
  amplectobelua: {
    ja: 'アンプレクトベルア', typicalCm: 45, cruise: 0.14, yaw: 0, fps: 30,
    clips: { swim: [0, 54] },
    spine: [], bend: 0, roll: 0.3, pitch: 0.25,
  },
  // 恐竜 4 種（陸の水槽「太古の森」）。クリップの範囲は MyApps/3DModel/<名前>/<名前>_clips.json。ゲームの素材のため、個人利用・学習用
  // 体長は、Biotope3 の恐竜の森の値（世界 16m）を水槽の縮尺 0.25 倍で写したもの
  triceratops: {
    ja: 'トリケラトプス', typicalCm: 50, cruise: 0.05, yaw: 0, fps: 30,
    clips: { idle: [0, 144], walk: [150, 209], flee: [215, 234] },
    feet: ['bone_E5CCF1E11902DC3A', 'bone_DD45E006C8F00192', 'bone_2CC3E50EDA428AE5', 'bone_144AF4E90BB0574D'], chain: 3,
    gaits: { walk: 'walk', run: 'flee', hunt: 'flee' }, spine: [], bend: 0, roll: 0,
  },
  brachiosaurus: {
    ja: 'ブラキオサウルス', typicalCm: 92, cruise: 0.05, yaw: 0, fps: 30,
    clips: { idle: [0, 240], walk: [246, 318], flee: [324, 369] },
    feet: ['Bone_FL_Foot', 'Bone_FR_Foot', 'Bone_BL_Foot', 'Bone_BR_Foot'], chain: 2,
    gaits: { walk: 'walk', run: 'flee', hunt: 'flee' }, spine: [], bend: 0, roll: 0,
  },
  compsognathus: {
    ja: 'コンプソグナトゥス', typicalCm: 38, cruise: 0.1, yaw: 0, fps: 30,
    clips: { idle: [0, 96], walk: [102, 137], chase: [491, 505], bite: [511, 596] },
    feet: ['bone_2CC3E50EDA428AE5', 'bone_144AF4E90BB0574D'], chain: 3,
    gaits: { walk: 'walk', run: 'chase', hunt: 'chase' }, spine: [], bend: 0, roll: 0,
  },
  tyrannosaurus: {
    ja: 'ティラノサウルス', typicalCm: 88, cruise: 0.1, yaw: 0, fps: 30,
    clips: { idle: [0, 180], walk: [186, 234], flee: [240, 267], chase: [585, 612], bite: [618, 690] },
    feet: ['bip_toe_l', 'bip_toe_r'], chain: 3,
    gaits: { walk: 'walk', run: 'flee', hunt: 'chase' }, spine: [], bend: 0, roll: 0,
  },
  // 自作の恐竜 4 種（陸の水槽「恐竜の谷」）。形・皮膚・骨・動きとも自作（MyApps/3DModel/DinoOwn。クリップの範囲は <名前>_clips.json）
  tricera: {
    ja: 'トリケラトプス', typicalCm: 50, cruise: 0.05, yaw: 0, fps: 30,
    clips: { idle: [0, 240], walk: [246, 306], flee: [312, 334] },
    feet: ['toe_l', 'toe_r', 'finger_l', 'finger_r'], chain: 3, ik: 'hinge',
    gaits: { walk: 'walk', run: 'flee', hunt: 'flee' }, spine: [], bend: 0, roll: 0,
  },
  brachio: {
    ja: 'ブラキオサウルス', typicalCm: 110, cruise: 0.05, yaw: 0, fps: 30,
    clips: { idle: [0, 240], walk: [246, 330], flee: [336, 390] },
    feet: ['toe_l', 'toe_r', 'finger_l', 'finger_r'], chain: 3, ik: 'hinge',
    gaits: { walk: 'walk', run: 'flee', hunt: 'flee' }, spine: [], bend: 0, roll: 0,
  },
  compy: {
    ja: 'コンプソグナトゥス', typicalCm: 30, cruise: 0.1, yaw: 0, fps: 30,
    clips: { idle: [0, 180], walk: [186, 204], flee: [210, 220], chase: [538, 548], bite: [554, 626] },
    feet: ['toe_l', 'toe_r'], chain: 3, ik: 'hinge',
    gaits: { walk: 'walk', run: 'flee', hunt: 'chase' }, spine: [], bend: 0, roll: 0,
  },
  rex: {
    ja: 'ティラノサウルス', typicalCm: 88, cruise: 0.1, yaw: 0, fps: 30,
    clips: { idle: [0, 180], walk: [186, 234], flee: [240, 267], chase: [585, 612], bite: [618, 690] },
    feet: ['toe_l', 'toe_r'], chain: 3, ik: 'hinge',
    gaits: { walk: 'walk', run: 'flee', hunt: 'chase' }, spine: [], bend: 0, roll: 0,
  },
};

const BEND_GAIN = 0.45; // 旋回の角速度 1 rad/s あたりの、体を曲げる角度の合計 [rad]
const ROLL_GAIN = 0.25; // 旋回の角速度 1 rad/s あたりの、傾ける角度 [rad]
const FADE = 0.5; // クリップを切り替えるときの、重ねて混ぜる時間 [s]
const BITE_RATE = 1.5; // 噛みつきのクリップの再生の速さ
const FAST_RATE = 1.8; // 追跡・逃避のクリップを等速で再生する速さ（巡航速度に対する倍率）

const loaded = new Map(); // id → 読み込みの Promise
const ready = new Map(); // id → { scene, clips, box }（読み込みが済んだもの）
/** 読み込みが済んだモデル（walker.js が使う） */
export const rigSource = (id) => ready.get(id);

/**
 * モデル（形・材質・テクスチャ）の GPU のメモリを返す。close: 画像のメモリも返す（ほかで使っていない画像だけ）
 * 水槽を切り替えたとき、使わなくなったモデルに使う（持ち続けると、切り替えのたびにテクスチャが積み上がる）
 */
export function freeModel(root, close = false) {
  const textures = new Set();
  root.traverse((o) => {
    o.geometry?.dispose();
    o.skeleton?.dispose();
    for (const m of [].concat(o.material ?? [])) {
      for (const v of Object.values(m)) if (v?.isTexture) textures.add(v);
      for (const u of Object.values(m.uniforms ?? {})) if (u?.value?.isTexture) textures.add(u.value);
      m.dispose();
    }
  });
  for (const t of textures) {
    t.dispose();
    if (close) t.source?.data?.close?.();
  }
}

/**
 * モデルの画像（ImageBitmap）のメモリを、GPU へ送った直後に返す。
 * three.js は、送った後も画像を持ち続ける（4096 × 4096 で 1 枚 64MB。恐竜の谷の 4 種で約 510MB）
 * 画像を返したテクスチャは、送り直せない（dispose した後は使わない。捨てるときは freeModel でモデルごと捨てる）
 */
export function dropImages(root) {
  root.traverse((o) => {
    for (const m of [].concat(o.material ?? [])) {
      for (const t of [...Object.values(m), ...Object.values(m.uniforms ?? {}).map((u) => u?.value)]) {
        if (!t?.isTexture || t.onUpdate || typeof t.source?.data?.close !== 'function') continue;
        t.onUpdate = () => {
          t.source.data.close();
          t.onUpdate = null;
        };
      }
    }
  });
}

/** keep（種の id の集合）に無い、読み込み済みのモデルを捨てる。捨てた id を返す */
export function releaseRigs(keep) {
  const gone = [];
  for (const [id, src] of ready) {
    if (keep.has(id)) continue;
    freeModel(src.scene, true);
    ready.delete(id);
    loaded.delete(id);
    gone.push(id);
  }
  return gone;
}

/** glb を読み込み、クリップへ分ける */
export function loadRig(id) {
  let p = loaded.get(id);
  if (!p) {
    p = new GLTFLoader().loadAsync(`${MODEL_DIR}${id}.glb`).then((gltf) => {
      const rig = RIGS[id];
      const whole = gltf.animations[0];
      const clips = {};
      if (!whole) {
        // 骨もクリップも無いモデル（サンヨウチュウ）
      } else if (rig.clips) {
        // フレームの範囲で切り出す（範囲の両端を含めるため、半フレーム広げる）
        for (const [name, [start, end]] of Object.entries(rig.clips)) {
          clips[name] = THREE.AnimationUtils.subclip(whole, name, start - 0.5, end + 0.5, rig.fps);
        }
      } else {
        clips.idle = whole;
      }
      // 静止姿勢の箱（骨で動かした後の形で測る）
      gltf.scene.updateMatrixWorld(true);
      const box = new THREE.Box3();
      gltf.scene.traverse((o) => {
        if (!o.isMesh) return;
        if (o.isSkinnedMesh) {
          o.computeBoundingBox();
          box.union(o.boundingBox.clone().applyMatrix4(o.matrixWorld));
          o.frustumCulled = false; // 骨で動くため、静止姿勢の箱での視錐台の判定を使わない
        } else {
          o.geometry.computeBoundingBox();
          box.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld));
        }
        o.receiveShadow = true;
        for (const m of [].concat(o.material)) polish(m, rig.thin?.[m.name] ?? 0, !!rig.feet);
      });
      dropImages(gltf.scene);
      ready.set(id, { scene: gltf.scene, clips, box });
    });
    loaded.set(id, p);
  }
  return p;
}

/**
 * 材質を水の中の見え方に合わせる（魚キットの魚の材質にならう）。
 *   金属感なし・濡れた表面の粗さ（0.6 以下）／光の網目（背に落ちる）／薄い部位の透け／半透明の材質は、切り抜き（深度を書く）に替える
 * thin: 光が透ける割合（0 なら透けない）
 */
function polish(m, thin, dry = false) {
  if (!m.isMeshStandardMaterial) return;
  if (m.map) m.map.anisotropy = 8;
  // 金属の面は、暗い部屋の映り込みで黒く沈む（ハルキゲニアの材質は金属感の画像つき。実測）
  m.metalnessMap = null;
  m.metalness = 0;
  if (dry) m.roughness = Math.max(m.roughness, 0.75); // 陸の種（恐竜）: 乾いた皮膚
  else if (!m.roughnessMap) m.roughness = Math.min(m.roughness, 0.6);
  if (m.transparent) {
    // 半透明のままだと、水面・ガラスの鏡像や粒との前後が崩れる
    m.transparent = false;
    m.depthWrite = true;
    m.alphaTest = 0.5;
  }
  addCaustics(m);
  if (thin > 0) addThin(m, thin);
}

/**
 * 薄い部位（ひれ・側葉・鰓）の透け: 面の裏から当たる主の照明の光を、透ける割合 T だけ足す。
 *   足す光 ＝ 面の色 × T × max(0, −n・l) × 主の照明の強さ ÷ π      n: 面の法線（見ている側）　l: 照明への向き
 * 照明への向きは、水槽の上の主のスポットの向き（tank.js の #aimLights）で固定。影は考えない
 */
function addThin(mat, t) {
  const caustic = mat.onBeforeCompile; // 光の網目（uAqK ＝ 0.5 × 明るさ を持つ）
  mat.onBeforeCompile = (sh) => {
    caustic(sh);
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
      {
        vec3 aqL = normalize((viewMatrix * vec4(-0.3, 0.93, -0.18, 0.0)).xyz);
        totalEmissiveRadiance += diffuseColor.rgb * ${t.toFixed(3)} * max(0.0, dot(-normal, aqL)) * uAqK * 2.67;
      }`,
    );
  };
  mat.customProgramCacheKey = () => `aq-caustic2-thin${t.toFixed(3)}`;
  mat.needsUpdate = true;
}

/**
 * 歩きのさざ波: 体の縁（左右の端）を、尾から頭へ進む波で上下させる（下で動く脚の代わり）。
 * 材質は個体ごとに複製して渡す（位相 phase と強さ gain が個体ごとに違う）
 *   Δy ＝ A × smoothstep(0.3, 1, |x| ÷ 半幅) × sin(k × z ＋ 位相) × 強さ
 */
function addRipple(mat, u) {
  mat.userData.aq = false; // 複製で写った「差し込み済み」の印を消す（差し込みそのものは複製されない）
  addCaustics(mat);
  const caustic = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh) => {
    caustic(sh);
    Object.assign(sh.uniforms, { uRipPhase: u.phase, uRipGain: u.gain, uRipShape: u.shape });
    sh.vertexShader = 'uniform float uRipPhase;\nuniform float uRipGain;\nuniform vec3 uRipShape;\n' + sh.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      transformed.y += uRipShape.x * smoothstep(0.3, 1.0, abs(position.x) / uRipShape.y) * sin(position.z * uRipShape.z + uRipPhase) * uRipGain;`,
    );
  };
  mat.customProgramCacheKey = () => 'aq-caustic2-ripple';
  mat.needsUpdate = true;
}

const q = new THREE.Quaternion();
const up = new THREE.Vector3();

export class RigActor {
  constructor(id, length, src) {
    const rig = RIGS[id];
    this.rig = rig;
    this.length = length; // 体長 [m]
    // 魚キットと同じ名前の設定。glide（蹴って滑る泳ぎ）は持たない
    this.p = { cruise: rig.cruise, glide: 0 };
    this.nominal = rig.cruise * Math.sqrt(length / (rig.typicalCm / 100)); // この大きさでの巡航速度 [m/s]
    this.drive = null;
    this.speed = 0;
    this.turn = 0; // 旋回の角速度（なめらかにした値）[rad/s]
    this.turnRadius = (rig.turnRadius ?? 0.6) * length; // 旋回の半径の下限 [m]。School が、角速度を 速さ ÷ この半径 までに制限する（その場で回らない）
    this.motion = 'swim';
    this.state = '';

    // 入れ子: object（位置・向き・生まれたときの倍率を School が動かす）→ bank（傾き）→ fit（大きさ・向き・中心合わせ）→ モデル
    const model = clone(src.scene);
    const size = src.box.getSize(new THREE.Vector3());
    const center = src.box.getCenter(new THREE.Vector3());
    const along = Math.abs(Math.sin(rig.yaw)) > 0.5 ? size.x : size.z; // 進む向きの長さ
    const s = length / along;
    this.height = size.y * s; // 体の高さ [m]（歩く種を砂の面へ下ろすのに使う）
    this.fit = new THREE.Group();
    this.fit.rotation.y = rig.yaw;
    this.fit.scale.setScalar(s);
    this.fit.position.copy(center).multiplyScalar(-s).applyAxisAngle(new THREE.Vector3(0, 1, 0), rig.yaw);
    this.fit.add(model);
    this.bank = new THREE.Group();
    this.bank.add(this.fit);
    this.object = new THREE.Group();
    this.object.add(this.bank);

    // クリップ
    this.mixer = new THREE.AnimationMixer(model);
    this.actions = {};
    // クリップは全部を再生したままにし、重み（合計 1）だけを動かして混ぜる。
    // three.js の crossFadeTo は、混ぜている途中で次の切り替えが来ると重みが 1 から始まり、姿勢が跳ぶ
    this.weights = {};
    for (const [name, clip] of Object.entries(src.clips)) {
      const action = (this.actions[name] = this.mixer.clipAction(clip));
      action.play();
      action.time = Math.random() * clip.duration; // 個体ごとに位相をずらす
      action.setEffectiveWeight(0);
      this.weights[name] = 0;
    }
    if (this.actions.bite) {
      this.actions.bite.setLoop(THREE.LoopOnce);
      this.actions.bite.clampWhenFinished = true;
    }
    this.hasClips = Object.keys(this.actions).length > 0;

    // 歩きのさざ波（骨の無いモデル）。モデルの座標での寸法を渡す: 振れ幅・半幅・波数
    this.ripple = null;
    if (rig.ripple) {
      const along0 = Math.abs(Math.sin(rig.yaw)) > 0.5 ? size.x : size.z;
      this.ripple = {
        phase: { value: Math.random() * 6.28 }, gain: { value: 0 },
        shape: { value: new THREE.Vector3(rig.ripple.amp * along0, 0.5 * size.x, (rig.ripple.waves * 2 * Math.PI) / along0) },
        mats: [],
      };
      model.traverse((o) => {
        if (!o.isMesh) return;
        o.material = o.material.clone();
        addRipple(o.material, this.ripple);
        this.ripple.mats.push(o.material);
      });
    }
    this.clip = this.actions.swim ? 'swim' : 'idle'; // いま重みを 1 へ向けているクリップ
    this.fade = FADE;
    if (this.hasClips) this.weights[this.clip] = 1;
    this.biting = 0; // 噛みつきのクリップの残り時間 [s]

    // 旋回で曲げる骨。曲げる軸は「モデルの上」を、骨の座標で表した向き（静止姿勢で求める）
    this.spine = [];
    model.updateMatrixWorld(true);
    const rootInv = new THREE.Quaternion().copy(model.getWorldQuaternion(q)).invert();
    for (const name of rig.spine) {
      const bone = model.getObjectByName(name);
      if (!bone) continue;
      const inModel = bone.getWorldQuaternion(new THREE.Quaternion()).premultiply(rootInv);
      up.set(0, 1, 0).applyQuaternion(inModel.invert());
      this.spine.push({ bone, axis: up.clone(), anim: bone.quaternion.clone(), wrote: bone.quaternion.clone() });
    }

    // 最初のフレームから、クリップの姿勢で現れる（更新の前に描かれると、静止姿勢が 1 フレーム見える）
    this.#blend(0);
    this.mixer.update(0);
  }

  get currentSpeed() {
    return this.speed;
  }

  /** 口の位置（体の中心から。魚キットと同じ） */
  getMouth(out = new THREE.Vector3()) {
    return out.set(0, 0, this.length * 0.47).applyQuaternion(this.object.quaternion);
  }

  /** motion: 魚キットの動きの名前（swim・power・hover・bite）　state: 生態系の状態（hunt・flee ほか） */
  setMotion(motion, state = '') {
    this.motion = motion;
    this.state = state;
  }

  /** 重みを 1 へ向けるクリップを選ぶ（無い名前は swim、それも無ければ idle） */
  #play(name, fade = FADE) {
    this.clip = this.actions[name] ? name : this.actions.swim ? 'swim' : 'idle';
    this.fade = fade;
  }

  /** 重みを、選んだクリップは 1 へ、ほかは 0 へ、一定の速さで動かす（合計は 1 に保つ） */
  #blend(dt) {
    const step = dt / this.fade;
    let sum = 0;
    for (const name in this.weights) {
      const goal = name === this.clip ? 1 : 0;
      const w = this.weights[name];
      this.weights[name] = w + THREE.MathUtils.clamp(goal - w, -step, step);
      sum += this.weights[name];
    }
    for (const name in this.weights) this.actions[name].setEffectiveWeight(this.weights[name] / sum);
  }

  update(dt) {
    const want = this.drive ? Math.max(0, this.drive.speed) : 0;
    const yawRate = this.drive ? this.drive.turnRate : 0;
    // 速さと旋回は、一次遅れで追従させる
    this.speed += (want - this.speed) * Math.min(1, dt * 1.5);
    this.turn += (yawRate - this.turn) * Math.min(1, dt * 3);

    // クリップの選択。噛みつきは 1 回を最後まで再生する
    if (this.motion === 'bite' && this.actions.bite && this.biting <= 0) {
      this.#play('bite', 0.15);
      this.actions.bite.reset(); // 最初のフレームから 1 回再生する（重みは #blend が決める）
      this.actions.bite.timeScale = BITE_RATE;
      this.biting = this.actions.bite.getClip().duration / BITE_RATE;
    }
    if (!this.hasClips) {
      // クリップの無いモデル
    } else if (this.biting > 0) {
      this.biting -= dt;
    } else if (this.rig.gait) {
      // クリップ 1 本が歩きの動き: 進む速さに比例させる（止まると脚も止まる）
      this.#play('idle');
      this.actions.idle.timeScale = THREE.MathUtils.clamp(this.speed / this.nominal, 0, 1.6);
    } else {
      const ratio = this.speed / this.nominal;
      let name = 'swim';
      let rate = THREE.MathUtils.clamp(ratio, 0.5, 1.6);
      if (this.motion === 'hover' || this.motion === 'bite') {
        name = 'idle';
        rate = 1;
      } else if (this.state === 'hunt' && this.actions.chase) {
        name = 'chase';
        rate = THREE.MathUtils.clamp(ratio / FAST_RATE, 0.6, 1.3);
      } else if (this.state === 'flee' && this.actions.flee) {
        name = 'flee';
        rate = THREE.MathUtils.clamp(ratio / FAST_RATE, 0.6, 1.3);
      }
      this.#play(name);
      this.actions[this.clip].timeScale = rate;
    }
    this.#blend(dt);
    this.mixer.update(dt);
    if (this.ripple) {
      // 波 1 周期で stride × 体長だけ進む。止まると波も消える
      this.ripple.phase.value = (this.ripple.phase.value + (2 * Math.PI * this.speed * dt) / (this.rig.ripple.stride * this.length)) % (2 * Math.PI);
      const goal = Math.min(1, this.speed / (0.3 * this.nominal));
      this.ripple.gain.value += (goal - this.ripple.gain.value) * Math.min(1, dt * 3);
    }

    // 旋回: 曲がる側へ体を曲げ、内側へ傾ける
    const rig = this.rig;
    if (this.spine.length > 0) {
      const each = THREE.MathUtils.clamp(-this.turn * BEND_GAIN, -rig.bend, rig.bend) / this.spine.length;
      for (const sp of this.spine) {
        // ミキサーは値が変わったときだけ骨へ書く。書かれていなければ、前回のアニメの値を使う
        if (!sp.bone.quaternion.equals(sp.wrote)) sp.anim.copy(sp.bone.quaternion);
        sp.bone.quaternion.copy(sp.anim).multiply(q.setFromAxisAngle(sp.axis, each));
        sp.wrote.copy(sp.bone.quaternion);
      }
    }
    this.bank.rotation.z = THREE.MathUtils.clamp(-this.turn * ROLL_GAIN, -rig.roll, rig.roll);
  }

  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.mixer.getRoot());
    if (this.ripple) for (const m of this.ripple.mats) m.dispose();
    this.object.traverse((o) => o.skeleton?.dispose()); // 個体ごとの骨の行列のテクスチャ
  }
}

/** 個体を作る（loadRig の後で呼ぶ） */
export function createRig(id, lengthCm) {
  return new RigActor(id, lengthCm / 100, ready.get(id));
}
