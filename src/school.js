// 魚の遊泳と生態系。体の動き（尾の振り・体の曲がり・ひれ）は魚キットが行い、ここは「どの状態で・どこへ・どの速さで・どれだけ曲がるか」を決める。
//
// 1 匹の毎フレームの流れ（CLAUDE.md 5-2）:
//   1. エネルギー収支 … 代謝と獲得。0 以下で餓死（behaviors.js の ENERGY）
//   2. 状態の選択     … 行動則を優先度順に評価し、最初に成立した状態になる（捕食・逃避・群れ・休息・徘徊）
//   3. 希望方向       … 状態の目標点 ＋ 群れ（分離・整列・結合）。生息域の境界へ近づく成分を除く（habitat.js）
//   4. 進路の先読み   … 向きの候補（左右 12 × 上下 3）ごとに 1.6 秒先まで進めてみて、当たらない向きを選ぶ
//   5. 体の運動       … ヨーの角速度を上限つきの一次遅れで、上下の向きをばねとダンパで追従させ、魚キットへ速さと旋回を渡して前へ進める
//   6. 捕食・繁殖     … 噛みついた獲物のエネルギーを減らし、0 以下なら捕食。閾値を超えたら近くに 1 匹増やす
import * as THREE from 'three';
import { loadFish, createFish, FISH, FishActor } from '../kit/fish-kit.js';
import { HABITATS, FISH_KINDS, STYLES, ACTS, MAX_FISH } from './catalog.js';
import { TUNE, ENERGY } from './behaviors.js';
import { Habitat } from './habitat.js';
import { RIGS, loadRig, createRig, releaseRigs } from './rig.js';
import { createWalker } from './walker.js';

const FISH_DIR = new URL('../kit/fish/', import.meta.url).href;
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = THREE.MathUtils.clamp;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** 進路の先読みで試す向きの差 [rad]（行きたい向きに対して） */
const CANDIDATES = [0, 0.3, -0.3, 0.6, -0.6, 1.0, -1.0, 1.5, -1.5, 2.2, -2.2, Math.PI];
const ELEVS = [0, 0.4, -0.4]; // 上下の向きの候補 [rad]（行きたい向きに対して）
const BODY_R = 0.45; // 魚どうしの重なりの半径 [2 匹の体長の平均に対する割合]
const FISH_COST = 2.5; // 重なりの費用の重み（壁・石の 4 より軽い）
const REVERSE_COST = 0.8; // 旋回の向きを切り返す候補の費用
const MAX_NEAR = 8; // 先読みで避ける相手の数の上限
const LOOKAHEAD = 1.6; // 先読みの長さ [s]
const STEPS = 8; // 先読みの刻み数
const PLAN_EVERY = [0.18, 0.3]; // 先読みをやり直す間隔 [s]
const NOSE = 0.5; // 体の中心から鼻先までの長さ [体長]
const MOUTH = 0.47; // 体の中心から口までの長さ [体長]（魚キットと同じ）
const CRUISE_MAX = 1.2; // 巡航速度の上限 [体長/s]
const SPEED_TAU = 0.6; // 速度倍率の時定数 [s]（状態が変わったとき、この時間をかけて加速・減速する）
const FAST = 1.2; // この速度倍率より速い状態（疾走・逃避・捕食）は、旋回の角速度の上限を 1.6 倍にし、魚キットの「蹴って滑る」泳ぎを止める
const BITE_TIME = 1.0; // 噛みつきの時間 [s]。捕食者は止まって頭を振り、獲物は口にくわえられる。終わりに捕食が成立する
const PITCH_MAX = 0.6; // 仰角の上限 [rad]（魚キットの魚）
const ELEV_KEEP = 0; // 先読みのコスト: 前回選んだ上下の向きからの差 [rad] に掛ける重み
const ELEV_TAU = 0.6; // 先読みが選んだ上下の向きへ、目標の仰角を近づける時定数 [s]（候補の入れ替わりで体が上下に振れるのを防ぐ）
const HOLD_TAU = 0.12; // くわえた獲物を口の位置へ引き寄せる時定数 [s]
const HOLD_TIME = 0.3; // 獲物を口にくわえている時間 [s]。過ぎると獲物は消える（縮めない）
const GROW_TIME = 3; // 生まれた魚が元の大きさになるまでの時間 [s]
const BORN_SCALE = 0.4; // 生まれた瞬間の大きさ（元の大きさに対する割合）

/** 種の id → その種を獲物にする種 */
const PREDATORS = new Map();
for (const k of FISH_KINDS) for (const id of k.prey ?? []) PREDATORS.set(id, [...(PREDATORS.get(id) ?? []), k]);
/** 行動則に群れを持つ種（目的地を群れで共有する） */
const FLOCKS = new Set(FISH_KINDS.filter((k) => k.behaviors.some((b) => b.name === 'flock')).map((k) => k.id));

const loaded = new Map();
function ensureLoaded(id) {
  let p = loaded.get(id);
  if (!p) loaded.set(id, (p = RIGS[id] ? loadRig(id) : loadFish(FISH_DIR, [id])));
  return p;
}

/** 名前（ja）と標準の体長（typicalCm）を引く。骨で動く自作の種は rig.js の表、ほかは魚キットの一覧から */
export const fishInfo = (id) => RIGS[id] ?? FISH.find((f) => f.id === id);

function pickAct(acts) {
  let r = Math.random() * Object.values(acts).reduce((a, b) => a + b, 0);
  for (const [k, v] of Object.entries(acts)) if ((r -= v) <= 0) return k;
  return 'cruise';
}

const tmp = new THREE.Vector3();
const want = new THREE.Vector3();
const probe = new THREE.Vector3();
const aim = new THREE.Vector3();
const nose = new THREE.Vector3();

export class School {
  agents = [];
  /** 生態系（エネルギー収支・捕食・逃避・休息・繁殖・餓死）を動かすか。false なら個体数は設定のまま */
  eco = false;
  /** 生態時間の倍率（エネルギー収支だけを速める。遊泳は実時間） */
  ecoSpeed = 1;
  /** 泳ぐ速さの倍率（UI の「泳ぐ速さ」。巡航速度に掛ける） */
  pace = 1;
  /** 時刻 [s] */
  time = 0;
  /** 出来事の通知: { type: 'eaten' 捕食された / 'starved' 餓死 / 'born' 誕生, kind: 種, by: 捕食した種 } */
  onEvent = null;
  /** 先読みの数（確認用） */
  stats = { plans: 0, blocked: 0 };
  #tank;
  #habitat;
  #goals = new Map(); // 群れる種の id → 群れで共有する目的地 { p, t }
  #byKind = new Map(); // 種の id → 個体（フレームの最初に作り直す）
  #live = new Map(); // 種の id → いまの個体数
  #cap = new Map(); // 種の id → 設定の数（＝ 個体数の上限）
  #tune = new Map(); // 種の id → 種ごとの値 { speed, metabolic, income, preyGain, hungry, reproduce }（behaviors.js の TUNE）
  #near = []; // 先読みで避ける相手（1 匹の先読みの間だけ使う）

  constructor(tank) {
    this.#tank = tank;
    this.#habitat = new Habitat(tank);
  }

  /** 種ごとの値（個体は、この表を共有して参照する。設定が変わると、その場で効く） */
  #tuneOf(id) {
    let t = this.#tune.get(id);
    if (!t) this.#tune.set(id, (t = Object.fromEntries(TUNE.map((p) => [p.key, p.def]))));
    return t;
  }

  /** 種のいまの個体数 */
  count(id) {
    return this.#live.get(id) ?? 0;
  }

  /**
   * 設定の魚（種類 → 数と倍率）に合わせる。
   * 生態系が止まっている間は、設定の数ちょうどにする。
   * 動いている間は、設定の数は上限（環境収容力）で、数の増減だけを反映する（捕食で減った分は戻さない）。
   * exact: 数を画面で変えた種の id。その種は、設定の数ちょうどにする（画面の数は、いまの個体数）
   */
  async setPopulation(fish, eco = false, exact = null) {
    await Promise.all(Object.keys(fish).map(ensureLoaded));
    const switched = eco !== this.eco;
    this.eco = eco;
    for (const kind of FISH_KINDS) {
      const wantN = fish[kind.id]?.n ?? 0;
      const scale = fish[kind.id]?.scale ?? 1;
      let mine = this.agents.filter((a) => a.kind === kind);
      // 種ごとの値を設定から写す（無い値は既定）。速さは、いまいる個体の巡航速度へ掛け直す
      const tune = this.#tuneOf(kind.id);
      for (const p of TUNE) tune[p.key] = fish[kind.id]?.[p.key] ?? p.def;
      for (const a of mine) a.cruise = a.cruise0 * tune.speed;
      let before = this.#cap.get(kind.id) ?? 0;
      // 大きさが変わった魚は作り直す
      if (mine.length && Math.abs(mine[0].scale - scale) > 1e-3) {
        mine.forEach((a) => this.#remove(a));
        mine = [];
        before = 0;
      }
      const n = eco && !switched && kind.id !== exact ? clamp(mine.length + wantN - before, 0, wantN) : wantN;
      for (let i = mine.length; i < n; i++) this.#add(kind, scale);
      for (let i = mine.length - 1; i >= n; i--) this.#remove(mine[i]);
      this.#cap.set(kind.id, wantN);
    }
    if (switched) for (const a of this.agents) this.#calm(a);
  }

  /** 個体数を設定の数へ戻し、エネルギーを抽選し直す */
  async restore(fish, eco = false) {
    this.#cap.clear();
    await this.setPopulation(fish, eco);
    for (const a of this.agents) this.#calm(a);
  }

  /** 継続中の状態を止め、エネルギーを初期値の範囲から抽選し直す */
  #calm(a) {
    a.energy = rand(...ENERGY.start);
    a.ongoing = null;
    a.cooldowns.length = 0;
    a.biteT = 0;
  }

  /** 水槽の大きさや置いた物が変わったとき、水槽の外や物の中にいる魚を置き直す */
  refit() {
    this.#goals.clear();
    for (const a of this.agents) {
      a.goalT = 0;
      if (this.#tank.penetration(a.pos, a.len * 0.3) > 0) this.#place(a);
    }
  }

  /** 1 匹増やす。parent があれば、その近くに小さく生む */
  #add(kind, scale, parent = null) {
    const info = fishInfo(kind.id);
    const make = RIGS[kind.id]?.feet ? createWalker : RIGS[kind.id] ? createRig : createFish; // 歩く種（恐竜）・骨で動く種・魚キットの魚
    const actor = make(kind.id, info.typicalCm * scale);
    const a = {
      kind, scale, actor,
      style: STYLES[kind.style],
      len: actor.length,
      walk: !!HABITATS[kind.habitat].walk, // 砂の上を歩く種
      pitch: actor.rig?.pitch ?? PITCH_MAX, // 仰角の上限 [rad]（骨で動く種は RIGS の pitch）
      tilt: 0, // 歩く種の、砂の傾きに合わせた前後の傾き [rad]
      tune: this.#tuneOf(kind.id), // 種ごとの値（速さ・代謝ほか）
      // 巡航速度 [m/s]（種ごとの速さを掛ける前）。歩く種は、歩きのクリップを等速で再生したときの速さ
      cruise0: actor.walkSpeed ?? Math.min(actor.p.cruise * Math.sqrt(scale), CRUISE_MAX * actor.length),
      cruise: 0, // 巡航速度 [m/s] ＝ cruise0 × 種ごとの速さ
      f: 1, // いまの速度倍率（状態の速度倍率へ、一次遅れで近づく）
      glide: actor.p.glide, // 魚キットの「蹴って滑る」泳ぎの強さ（種の値）
      pos: new THREE.Vector3(),
      yaw: rand(-Math.PI, Math.PI), yawGoal: 0, omega: 0, // ヨー角・目標のヨー角・ヨーの角速度
      elev: 0, elevGoal: 0, elevV: 0, // 上下の向き（上が正）・目標・その速度
      elevPlan: 0, // 先読みが選んだ上下の向き（elevGoal は、これへ時定数 ELEV_TAU で近づく）
      speed: 0,
      goal: new THREE.Vector3(), goalT: 0, // 目的地と、選び直すまでの残り時間
      act: 'cruise', actT: rand(0, 4), // ペース（低速・巡航・疾走・定位）と、その残り時間
      planT: rand(0, 0.3), slow: 1, vcap: 1,
      // 生態系
      energy: rand(...ENERGY.start),
      state: 'wander', // いまの状態（行動部品の名前）
      ongoing: null, // 継続中の目標設定 { layer, intent, until }
      cooldowns: [], // 行動則の添字 → 冷却が終わる時刻
      mem: { aim: new THREE.Vector3(), nextBite: 0 }, // 行動部品の記憶（目標点の置き場・次に噛みつける時刻）
      biteT: 0, // 噛みつきの残り時間
      caught: null, // 自分をくわえている捕食者（くわえられている間だけ）
      caughtT: 0, // 捕食が成立するまでの残り時間
      dive: false, // 捕食の状態（砂との接触距離を縮め、砂の上の獲物へ下りる。habitat.js）
      age: parent ? 0 : GROW_TIME, // 生まれてからの時間（GROW_TIME まで）
      dead: false,
    };
    a.cruise = a.cruise0 * a.tune.speed;
    if (parent) {
      this.#habitat.pointNear(a, parent.pos, 0.5 * a.len, 1.5 * a.len, a.pos);
      a.yaw = parent.yaw + rand(-0.5, 0.5);
      actor.object.scale.setScalar(BORN_SCALE);
    } else {
      this.#place(a);
    }
    a.yawGoal = a.yaw;
    this.newGoal(a);
    // 影を落とす（魚キットの水面用の影の板は除く）
    actor.object.traverse((o) => {
      if (o.isMesh && !o.userData.surfShadow) o.castShadow = true;
    });
    actor.object.position.copy(a.pos);
    actor.object.rotation.set(0, a.yaw, 0, 'YXZ');
    this.#tank.group.add(actor.object);
    this.agents.push(a);
    this.#live.set(kind.id, this.count(kind.id) + 1);
    return a;
  }

  /**
   * 次の水槽にいない種の個体を消し、モデルを捨てる（次の水槽を読み込む前に呼ぶ）。
   * 読み込んだ後に捨てると、前の水槽と次の水槽のテクスチャを同時に持つ（Vision Pro で、切り替えの途中に描画が止まった）
   */
  prune(fish) {
    const stays = (id) => fish[id]?.n > 0;
    for (const a of [...this.agents]) if (!stays(a.kind.id)) this.#remove(a);
    for (const id of releaseRigs(new Set(Object.keys(fish).filter(stays)))) loaded.delete(id);
  }

  /** いまの水槽にいない種のモデルを捨てる（水槽を作り直した後に呼ぶ。魚キットの魚は小さいため持ち続ける） */
  release() {
    const keep = new Set(this.agents.map((a) => a.kind.id));
    for (const [id, n] of this.#cap) if (n > 0) keep.add(id);
    for (const id of releaseRigs(keep)) loaded.delete(id);
  }

  #remove(a) {
    a.dead = true;
    this.#tank.group.remove(a.actor.object);
    a.actor.dispose();
    this.agents.splice(this.agents.indexOf(a), 1);
    this.#live.set(a.kind.id, this.count(a.kind.id) - 1);
  }

  #place(a) {
    this.#habitat.randomPoint(a, a.pos);
    a.omega = a.elevV = a.elev = 0;
  }

  // ---- 行動部品が使う世界の問い合わせ（behaviors.js） ----

  /** 目的地に着いたか（近づいたか、時間が切れた） */
  arrived(a) {
    return a.goalT <= 0 || a.pos.distanceTo(a.goal) < Math.max(0.08, a.len * 1.2);
  }

  /** 生息層の中から、目的地を選び直す */
  newGoal(a) {
    this.#habitat.randomPoint(a, a.goal);
    a.goalT = rand(6, 14);
  }

  /** 群れで共有する目的地 */
  groupGoal(a) {
    return this.#goals.get(a.kind.id)?.p ?? a.goal;
  }

  /**
   * 索敵半径 range [m] の中の、最近傍の獲物。次の個体は除く:
   * 個体数が被食者レフュージ以下の種・体長が自身の preyRatio 倍を超える個体
   */
  nearestPrey(a, range) {
    let best = null;
    for (const id of a.kind.prey) {
      if (this.count(id) <= ENERGY.refuge) continue;
      for (const b of this.#byKind.get(id) ?? []) {
        if (b.dead || b.caught || b.len > (a.kind.preyRatio ?? ENERGY.preyRatio) * a.len) continue;
        const dist = a.pos.distanceTo(b.pos);
        if (dist < range && !this.#hidden(a, b)) {
          range = dist;
          best = b;
        }
      }
    }
    return best;
  }

  /**
   * 獲物 b が、捕食者 a から隠れているか（物陰のレフュージ）。
   * 獲物の位置（砂の上の獲物は、a が下りられる高さまで上げた点）が、置いた物から a の体の余白（0.3 × 体長）の内側なら、a は近づけない。
   * 隠れた獲物を追うと、真上で上下と旋回を繰り返す（CLAUDE.md 8 章）
   */
  #hidden(a, b) {
    const gap = this.#habitat.diveGap(a);
    tmp.set(b.pos.x, Math.max(b.pos.y, this.#tank.floorAt(b.pos.x, b.pos.z) + gap), b.pos.z);
    return this.#tank.blocked(tmp, 0.3 * a.len, 0.7 * gap);
  }

  /** 逃避半径（天敵の体長 × radius）の中の、最近傍の天敵。天敵は、自身を獲物にできる個体（hunting が true なら、捕食の状態にある個体だけ） */
  nearestPredator(a, radius, hunting) {
    let best = null;
    let near = Infinity;
    for (const kind of PREDATORS.get(a.kind.id) ?? []) {
      for (const b of this.#byKind.get(kind.id) ?? []) {
        if (b.dead || a.len > (kind.preyRatio ?? ENERGY.preyRatio) * b.len || (hunting && b.state !== 'hunt')) continue;
        const dist = a.pos.distanceTo(b.pos);
        if (dist < radius * b.len && dist < near) {
          near = dist;
          best = b;
        }
      }
    }
    return best;
  }

  /** 口の位置（体の中心から、進む向きへ MOUTH × 体長。吻で捕る種は、さらに下へ mouthDown × 体長） */
  mouth(a, out) {
    const ce = Math.cos(a.elev) * MOUTH * a.len;
    const down = (RIGS[a.kind.id]?.mouthDown ?? 0) * a.len;
    return out.set(a.pos.x + Math.sin(a.yaw) * ce, a.pos.y + Math.sin(a.elev) * MOUTH * a.len - down, a.pos.z + Math.cos(a.yaw) * ce);
  }

  /** 旋回の半径の下限 [m]。吻で捕る種は、獲物の近く（狙う点から 1.5 × 体長 以内）で小回りする（吻の先を獲物へ合わせるため） */
  #radius(a) {
    const r = a.actor.turnRadius;
    if (a.state !== 'hunt' || !a.aimAt || !RIGS[a.kind.id]?.mouthDown) return r;
    return a.pos.distanceTo(a.aimAt) < 1.5 * a.len ? 0.55 * r : r;
  }

  /**
   * 捕食で向かう点。口が体の中心線より下にある種（吻で捕る種）は、獲物の真上（口の下がりの分）を狙い、
   * 吻の先を獲物に合わせる。ほかの種は、獲物の位置
   */
  aim(a, prey) {
    const down = (RIGS[a.kind.id]?.mouthDown ?? 0) * a.len;
    if (!down) return prey.pos;
    const q = prey.walk ? prey.actor.object.position : prey.pos;
    return (a.aimAt ??= new THREE.Vector3()).set(q.x, q.y + down, q.z);
  }

  /** 自身の口から、獲物の中心までの距離 [m]。砂の上を歩く獲物は、表示の位置（砂の面）で測る */
  mouthDistance(a, prey) {
    return this.mouth(a, tmp).distanceTo(prey.walk ? prey.actor.object.position : prey.pos);
  }

  /** 肉食の種に、いま捕食できる獲物がいるか（UI の注意書き用）。体長は設定の倍率から求める */
  static hasPrey(kind, fish) {
    const len = (id) => fishInfo(id).typicalCm * (fish[id]?.scale ?? 1);
    return (kind.prey ?? []).some((id) => (fish[id]?.n ?? 0) > ENERGY.refuge && len(id) <= (kind.preyRatio ?? ENERGY.preyRatio) * len(kind.id));
  }

  // ---- 毎フレーム ----

  update(dt) {
    dt = Math.min(dt, 0.05);
    this.time += dt;
    // 種ごとの個体の表
    const byKind = this.#byKind;
    byKind.clear();
    for (const a of this.agents) {
      const list = byKind.get(a.kind.id);
      if (list) list.push(a);
      else byKind.set(a.kind.id, [a]);
    }
    // 群れる種の重心と、群れの目的地（重心が近づいたか、時間が切れたら選び直す）
    for (const [id, list] of byKind) {
      if (!FLOCKS.has(id)) continue;
      tmp.set(0, 0, 0);
      for (const a of list) tmp.add(a.pos);
      tmp.divideScalar(list.length);
      const first = list[0];
      let goal = this.#goals.get(id);
      if (!goal) this.#goals.set(id, (goal = { p: this.#habitat.randomPoint(first, new THREE.Vector3()), t: rand(8, 16) }));
      goal.t -= dt;
      if (goal.t <= 0 || goal.p.distanceTo(tmp) < Math.max(0.12, first.len * 1.5)) {
        this.#habitat.randomPoint(first, goal.p);
        goal.t = rand(8, 16);
      }
    }
    // 途中で増減しても順番が崩れないよう、写しを回す
    for (const a of this.agents.slice()) if (!a.dead) this.#step(a, dt);
  }

  /**
   * 行動則を優先度順に評価し、最初に返された目標設定を採る（包摂アーキテクチャ）。
   * 継続中の目標設定があれば、それより上位だけを評価し、どれも成立しなければ継続する。冷却中の行動部品は飛ばす。
   * 生態系が止まっている間は、生態系の行動部品（捕食・逃避・休息）を飛ばす
   */
  #select(a) {
    const now = this.time;
    if (a.ongoing && now >= a.ongoing.until) {
      a.cooldowns[a.ongoing.layer] = now + a.ongoing.intent.cooldown;
      a.ongoing = null;
    }
    const list = a.kind.behaviors;
    const end = a.ongoing ? a.ongoing.layer : list.length;
    for (let i = 0; i < end; i++) {
      if ((list[i].eco && !this.eco) || now < (a.cooldowns[i] ?? 0)) continue;
      const it = list[i].decide(a, this);
      if (!it) continue;
      a.ongoing = null;
      // 継続中に噛みつきを繰り返さないよう、保持する目標設定からは獲物を外す
      if (it.duration > 0) a.ongoing = { layer: i, intent: { ...it, eat: null }, until: now + it.duration };
      else if (it.cooldown > 0) a.cooldowns[i] = now + it.cooldown;
      return it;
    }
    return a.ongoing.intent;
  }

  #step(a, dt) {
    const st = a.style;
    const L = a.len;
    if (a.caught) return this.#held(a, dt); // くわえられた獲物は、自分では動かない

    // 1. エネルギー収支: 代謝で減り、捕食しない種は一定の速さで増える。0 以下で餓死
    if (this.eco) {
      a.energy = Math.min(ENERGY.max, a.energy + ((a.kind.prey ? 0 : a.tune.income) - a.tune.metabolic) * dt * this.ecoSpeed);
      if (a.energy <= 0) return this.#die(a, 'starved');
    }

    // 2. 状態の選択。平常の状態（群れ・徘徊）は、速度倍率と動きをペースで決める
    a.goalT -= dt;
    //    噛みつきの間は、向きを保って止まり、頭を振る（状態は捕食のまま）
    const biting = a.biteT > 0;
    if (biting) a.biteT -= dt;
    const it = biting ? this.#biting(a) : this.#select(a);
    a.state = it.state;
    a.dive = it.state === 'hunt';
    a.actT -= dt;
    if (a.actT <= 0) {
      a.act = pickAct(st.acts);
      a.actT = rand(...ACTS[a.act].time);
    }
    let f = it.f;
    let motion = it.motion;
    if (it.paced) {
      f = ACTS[a.act].speed;
      motion = a.act === 'hover' ? 'hover' : a.act === 'run' ? 'power' : 'swim';
    }
    a.actor.setMotion(motion, it.state); // 状態は、骨で動く種がクリップ（追跡・逃避）を選ぶのに使う

    // 3. 行きたい向き = 目標点（可動領域へ収める）＋ 群れ
    this.#habitat.clampTarget(a, aim.copy(it.target));
    want.subVectors(aim, a.pos);
    const far = want.length();
    if (far > 1e-4) want.multiplyScalar(1 / far);
    const sc = st.school;
    let ax = 0, ay = 0, az = 0, n = 0; // 整列: 近くの仲間の向きの平均
    let cx = 0, cy = 0, cz = 0; // 結合: 近くの仲間の位置の平均
    for (const b of this.agents) {
      if (b === a || b === it.prey || b.caught) continue;
      tmp.subVectors(a.pos, b.pos);
      const dist = tmp.length();
      // 分離: 種を問わず、近い相手から離れる（追っている獲物は除く）。距離の基準は自分の体長（相手が大きくても 1.5 倍まで）
      const near = 0.5 * (L + Math.min(b.len, 1.5 * L));
      if (dist < near && dist > 1e-5) want.addScaledVector(tmp, (sc.sep * (1 - dist / near)) / dist);
      if (it.paced && b.kind === a.kind && sc.range > 0 && dist < sc.range * L) {
        ax += Math.sin(b.yaw) * Math.cos(b.elev);
        ay += Math.sin(b.elev);
        az += Math.cos(b.yaw) * Math.cos(b.elev);
        cx += b.pos.x; cy += b.pos.y; cz += b.pos.z;
        n++;
      }
    }
    if (n > 0) {
      want.x += (sc.ali * ax) / n;
      want.y += (sc.ali * ay) / n;
      want.z += (sc.ali * az) / n;
      tmp.set(cx / n, cy / n, cz / n).sub(a.pos);
      const dist = tmp.length();
      if (dist > 1e-5) want.addScaledVector(tmp, (sc.coh * Math.min(1, dist / (2 * L))) / dist);
    }
    if (it.paced) want.y *= 0.6; // 平常の状態では、上下の動きは控えめに
    if (a.walk) want.y = 0; // 歩く種は水平にだけ進む
    if (want.lengthSq() < 1e-8) want.set(Math.sin(a.yaw), 0, Math.cos(a.yaw));
    want.normalize();
    //    生息域: ガラス・砂・水面（平常の状態では生息層の端も）へ近づく成分を除く
    if (f > 0) this.#habitat.steer(a, want, it.paced);
    const wantYaw = Math.atan2(want.x, want.z);
    //    止まる状態（速度倍率 0: 休息・定位・噛みつき）では、体を水平へ戻す（近くの個体からの分離で、その場で上下に振れるのを防ぐ）
    const wantElev = f > 0 ? clamp(Math.asin(clamp(want.y, -1, 1)), -a.pitch, a.pitch) : 0;

    // 4. 進路の先読み（間隔を空けて行う）
    a.planT -= dt;
    if (a.planT <= 0) {
      a.planT = rand(...PLAN_EVERY);
      this.#plan(a, wantYaw, wantElev, it.prey);
    }

    // 5. 体の運動
    //    ヨー: 角速度 ω を、上限つきの目標 clamp(e × G, ±ωmax) へ一次遅れ（時定数 τ）で近づける。向きは ω の積分
    let e = wrap(a.yawGoal - a.yaw);
    let omegaMax = st.turn * (f > FAST ? 1.6 : 1) * (0.6 + 0.4 * Math.min(1, a.cruise / Math.max(L, 0.02)));
    //    骨で動く種は、その場で回らない: 角速度 ≤ 速さ ÷ 旋回の半径の下限。止まっている間は、ゆっくり向きを変えるだけ（巡航速度 × 0.2 の分）
    //    恐竜は、止まっている間は向きを変えない（接地した足が地面の上で回る）
    //    前をほかの恐竜にふさがれている間だけ、その場で足踏みしながら向きを変える
    const land = a.kind.habitat === 'land';
    const room = land ? this.#room(a, it.prey) : 1; // 前の恐竜との間隔（0 ＝ 触れている 〜 1 ＝ 空いている）
    //    ふさがれたら、相手の横を抜ける向き（相手の方位 ± 100°のうち、行きたい向きに近い方）へ回る
    if (room < 0.3) e = wrap(a.blockYaw + (wrap(a.yawGoal - a.blockYaw) >= 0 ? 1.75 : -1.75) - a.yaw);
    if (a.actor.turnRadius) omegaMax = Math.min(omegaMax, (land ? Math.max(a.speed, room < 0.5 ? 0.6 * a.cruise : 0) : Math.max(a.speed, 0.2 * a.cruise)) / this.#radius(a));
    const omegaGoal = clamp(e * 3.2, -omegaMax, omegaMax);
    a.omega += (omegaGoal - a.omega) * Math.min(1, dt / st.tau);
    if (land) a.omega = clamp(a.omega, -omegaMax, omegaMax);
    a.yaw = wrap(a.yaw + a.omega * dt);
    //    上下の向き: ばねとダンパ（臨界減衰）
    a.elevGoal += (a.elevPlan - a.elevGoal) * Math.min(1, dt / ELEV_TAU);
    const k = 3.5;
    a.elevV += (k * k * (a.elevGoal - a.elev) - 2 * k * a.elevV) * dt;
    a.elevV = clamp(a.elevV, -1.5, 1.5);
    a.elev += a.elevV * dt;
    if (a.walk) a.elev = a.elevGoal = a.elevPlan = a.elevV = 0;
    //    速さ: 状態の速度倍率 × 巡航速度。大きく曲がるときは落とす
    //    速度倍率は一次遅れで追従させ、急な加速を避ける。pace は UI の「泳ぐ速さ」
    a.f += (f - a.f) * Math.min(1, dt / SPEED_TAU);
    const target = Math.min(a.cruise * this.pace, a.vcap) * a.f * (1 - 0.35 * Math.min(1, Math.abs(e))) * a.slow * room;
    //    魚キットへ渡す。尾の振り・体の曲がり・傾き・ひれは、この速さと旋回から魚キットが決める
    //    速い状態（疾走・逃避・捕食）では「蹴って滑る」泳ぎを止める（蹴りの瞬間に、渡した速さの最大 2 倍まで出るため）
    a.actor.p.glide = f > FAST ? 0 : a.glide;
    a.actor.drive = { speed: target, turnRate: a.omega };
    a.actor.update(dt);
    a.speed = a.actor.currentSpeed;
    const ce = Math.cos(a.elev);
    //    恐竜は、前の恐竜に触れている間は進まない（体はすり抜けない。脚は、進んだ距離で動くので止まる）
    const go = land && room <= 0 ? 0 : a.speed;
    a.pos.x += Math.sin(a.yaw) * ce * go * dt;
    a.pos.y += Math.sin(a.elev) * go * dt;
    a.pos.z += Math.cos(a.yaw) * ce * go * dt;
    if (land) {
      a.pos.x += a.pushX * dt;
      a.pos.z += a.pushZ * dt;
      //    歩く種は、足の位置（体の中心から pivot だけ前）を支点に向きを変える: 足の位置が横へ動かないよう、体の中心を横へ動かす
      const z0 = a.actor.pivot;
      if (z0) {
        a.pos.x -= z0 * Math.cos(a.yaw) * a.omega * dt;
        a.pos.z += z0 * Math.sin(a.yaw) * a.omega * dt;
      }
    }
    this.#habitat.confine(a, dt);
    a.actor.object.position.copy(a.pos);
    a.actor.object.rotation.set(-a.elev, a.yaw, 0, 'YXZ');
    if (a.walk) this.#ground(a, dt);
    a.actor.settle?.(dt); // 歩く種（恐竜）: 接地中の足を地面に固定する
    if (a.age < GROW_TIME) {
      // 生まれた魚は、小さい姿から元の大きさへ育つ
      a.age = Math.min(GROW_TIME, a.age + dt);
      a.actor.object.scale.setScalar(BORN_SCALE + (1 - BORN_SCALE) * THREE.MathUtils.smoothstep(a.age / GROW_TIME, 0, 1));
    }

    // 6. 捕食・繁殖
    //    噛みつき: 獲物のエネルギーを減らし、0 以下なら口にくわえる。捕食の成立は BITE_TIME の後（#held）
    const prey = it.eat;
    if (prey && !prey.dead && !prey.caught) {
      prey.energy -= a.kind.bite ?? ENERGY.bite;
      a.biteT = BITE_TIME;
      if (prey.energy <= 0) {
        prey.caught = a;
        prey.caughtT = HOLD_TIME;
        prey.state = 'caught';
      }
    }
    //    繁殖: 閾値以上で、個体数が上限（設定の数）より少なければ、近くに 1 匹生む
    if (this.eco && a.energy >= a.tune.reproduce && this.count(a.kind.id) < (this.#cap.get(a.kind.id) ?? 0) && this.agents.length < MAX_FISH) {
      a.energy -= ENERGY.cost;
      this.#add(a.kind, a.scale, a);
      this.onEvent?.({ type: 'born', kind: a.kind });
    }
  }

  /** 噛みつきの間の目標設定: いまの向きの先を目標点にして止まる */
  #biting(a) {
    const ce = Math.cos(a.elev);
    a.mem.aim.set(a.pos.x + Math.sin(a.yaw) * ce * a.len, a.pos.y + Math.sin(a.elev) * a.len, a.pos.z + Math.cos(a.yaw) * ce * a.len);
    return { state: 'hunt', target: a.mem.aim, f: 0, motion: 'bite', paced: false, prey: null, eat: null };
  }

  /**
   * くわえられた獲物。捕食者の口へ引き寄せられ、もがき、噛みつきの後半で縮む。
   * 残り時間が 0 になると捕食が成立する（獲物を消し、捕食者のエネルギーを増やす）。捕食者が先に死んだら放される
   */
  #held(a, dt) {
    const by = a.caught;
    const obj = a.actor.object;
    a.caughtT -= dt;
    if (by.dead) {
      a.caught = null;
      a.energy = ENERGY.start[0];
      obj.scale.setScalar(1);
      return;
    }
    if (a.caughtT <= 0) {
      by.energy = Math.min(ENERGY.max, by.energy + by.tune.preyGain);
      return this.#die(a, 'eaten', by);
    }
    if (a.len <= by.len) a.pos.lerp(this.mouth(by, tmp), Math.min(1, dt / HOLD_TAU)); // 自分より大きい獲物は、くわえない（その場で消える）
    a.speed = a.omega = 0;
    a.actor.setMotion('hooked', 'flee'); // 魚キット: 掛かって暴れる動き。骨で動く種: 逃避のクリップ
    a.actor.drive = { speed: 0, turnRate: 0 };
    a.actor.update(dt);
    if (a.walk) return a.actor.settle?.(dt); // 歩く種は、その場に立ったまま
    obj.position.copy(a.pos);
    obj.rotation.set(-a.elev, a.yaw, 0, 'YXZ');
  }

  /**
   * 恐竜 a の前の、ほかの恐竜との間隔（0〜1）。体は、半径 0.3 × 体長の円とみなす。
   *   間隔 ＝ clamp((中心の距離 − 2 頭の半径の和) ÷ 余白, 0, 1)    余白 ＝ 0.25 × 体長 ＋ 0.5 秒で進む距離
   * 前（進む向きとの内積 > 0.1）の相手だけを数える（後ろから来る相手には止まらない）。捕食の相手 prey は除く（口を届かせる）
   */
  #room(a, prey) {
    const hx = Math.sin(a.yaw), hz = Math.cos(a.yaw);
    const margin = 0.25 * a.len + 0.5 * a.speed;
    let room = 1;
    a.pushX = a.pushZ = 0;
    for (const b of this.agents) {
      if (b === a || b === prey || b.dead || b.caught || b.kind.habitat !== 'land') continue;
      const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
      const d = Math.hypot(dx, dz);
      const gap = d - 0.3 * (a.len + b.len);
      if (gap < 0 && d > 1e-6) {
        // 重なっている相手（生まれた直後・横から寄った相手）からは、ゆっくり離れる（8cm/s まで）
        const v = Math.min(0.08, -2 * gap);
        a.pushX -= (dx / d) * v;
        a.pushZ -= (dz / d) * v;
      }
      if (gap >= margin || dx * hx + dz * hz < 0.1 * d) continue;
      if (gap / margin < room) {
        room = Math.max(0, gap / margin);
        a.blockYaw = Math.atan2(dx, dz); // ふさいでいる相手の方位
      }
    }
    return room;
  }

  /** 歩く種の表示: 脚を砂の面へ下ろし、進む向きの砂の傾きに体を合わせる（計算上の位置 a.pos は砂から浮かせたまま） */
  #ground(a, dt) {
    const tank = this.#tank;
    const L = a.len;
    const sx = Math.sin(a.yaw) * 0.3 * L, sz = Math.cos(a.yaw) * 0.3 * L;
    const ahead = tank.floorAt(a.pos.x + sx, a.pos.z + sz), behind = tank.floorAt(a.pos.x - sx, a.pos.z - sz);
    const slope = Math.atan2(ahead - behind, 0.6 * L);
    a.tilt += (slope - a.tilt) * Math.min(1, dt * 4);
    // 体の中心の高さ ＝ 砂の面 ＋ 足の裏から中心まで（歩く種は sole、ほかは体の高さの半分）
    a.actor.object.position.y = 0.5 * (ahead + behind) + (a.actor.sole ?? 0.5 * (a.actor.height ?? 0.2 * L)) * a.actor.object.scale.y - 0.002;
    a.actor.object.rotation.set(-a.tilt, a.yaw, 0, 'YXZ');
  }

  #die(a, type, by = null) {
    this.#remove(a);
    this.onEvent?.({ type, kind: a.kind, by: by?.kind });
  }

  /**
   * 進路の先読み。左右の向き 12 通り × 上下の向き 3 通りの候補ごとに、候補の向きへ曲がりながら LOOKAHEAD 秒進めてみる。
   * 費用 = 壁・砂・水面・石への当たりの深さ ＋ ほかの魚との重なり（どちらも近い時刻ほど重い）＋ 行きたい向きからの差。
   * いちばん安い候補を目標の向きにする。
   * いちばん安い候補でも先読みの前半（0.9 秒以内）に当たるときは、速さを 0.4 倍にして（小さく曲がれる）もう一度探す
   */
  #plan(a, wantYaw, wantElev, prey) {
    const { w, d, water } = this.#tank.dims;
    const L = a.len;
    // 旋回の直径が水槽の短い辺に収まる速さを上限にする: v ≤ ω × 0.35 × 短い辺
    a.vcap = a.style.turn * 0.35 * Math.min(w, d);
    const v = Math.max(a.speed, 0.5 * Math.min(a.cruise * this.pace, a.vcap), 0.03);
    // 先読みの間に届く範囲にいる魚を、位置・速度・重なりの半径の組で集める（近い順に MAX_NEAR 匹。追っている獲物は除く）
    const reach = v * LOOKAHEAD;
    const near = this.#near;
    near.length = 0;
    for (const b of this.agents) {
      if (b === a || b === prey || b.caught) continue;
      const r = BODY_R * (L + Math.min(b.len, 3 * L)) * 0.5;
      const dist = a.pos.distanceTo(b.pos);
      if (dist > reach + b.speed * LOOKAHEAD + r) continue;
      const ce = Math.cos(b.elev) * b.speed;
      near.push({ dist, x: b.pos.x, y: b.pos.y, z: b.pos.z, vx: Math.sin(b.yaw) * ce, vy: Math.sin(b.elev) * b.speed, vz: Math.cos(b.yaw) * ce, r });
    }
    if (near.length > MAX_NEAR) {
      near.sort((p, q) => p.dist - q.dist);
      near.length = MAX_NEAR;
    }
    let best = this.#search(a, wantYaw, wantElev, v);
    a.slow = 1;
    if (best.hit > 0.4) {
      const slow = this.#search(a, wantYaw, wantElev, v * 0.4);
      if (slow.cost + 0.3 < best.cost) {
        best = slow;
        a.slow = 0.4;
      }
    }
    this.stats.plans++;
    if (best.hit > 0.5) this.stats.blocked++;
    a.yawGoal = wantYaw + CANDIDATES[best.i];
    // 砂と水面へ近づく上下の向きは、その場で抑える
    const lo = this.#tank.floorAt(a.pos.x, a.pos.z) + (a.dive ? this.#habitat.diveGap(a) : L * 0.35), hi = water - L * 0.35;
    let elev = best.elev;
    if (a.pos.y < lo + L) elev = Math.max(elev, (-0.5 * (a.pos.y - lo)) / L);
    if (a.pos.y > hi - L) elev = Math.min(elev, (0.5 * (hi - a.pos.y)) / L);
    a.elevPlan = a.walk ? 0 : elev;
  }

  /** 速さ v で候補をすべて試し、いちばん安い候補 { i: 左右の候補の番号, elev: 上下の向き, cost, hit } を返す */
  #search(a, wantYaw, wantElev, v) {
    const tank = this.#tank;
    const L = a.len;
    const h = LOOKAHEAD / STEPS;
    const margin = L * 0.3;
    const reach = L * NOSE;
    const noseMargin = L * 0.1;
    // 捕食の状態では、砂まで下りる（habitat.js の floorGap）。上下の余白をそれより小さくして、下りた高さを「当たり」と数えない
    const marginY = a.dive ? 0.7 * this.#habitat.diveGap(a) : margin * 0.6;
    const omegaMax = a.actor.turnRadius ? Math.min(a.style.turn, v / this.#radius(a)) : a.style.turn;
    const near = this.#near;
    const best = { i: 0, elev: wantElev, cost: Infinity, hit: 0 };
    const ground = a.walk ? Math.max(HABITATS[a.kind.habitat].floor * L, 0.5 * (a.actor.height ?? 0) + 0.05 * L) : 0; // 歩く種: 砂からの高さを保って試す（上下の候補は使わない）
    for (let e = 0; e < (a.walk ? 1 : ELEVS.length); e++) {
      const goalElev = clamp(wantElev + ELEVS[e], -a.pitch, a.pitch);
      for (let i = 0; i < CANDIDATES.length; i++) {
        const goalYaw = wantYaw + CANDIDATES[i];
        let yaw = a.yaw;
        let elev = a.elev;
        probe.copy(a.pos);
        // 上下の向きの継続: 前回選んだ向きから離れる候補は高くする（上げる・下げるが先読みのたびに入れ替わるのを防ぐ）
        let cost = Math.abs(CANDIDATES[i]) * 0.5 + Math.abs(ELEVS[e]) * 0.8 + Math.abs(goalElev - a.elevPlan) * ELEV_KEEP;
        // 旋回の継続: いま回っている向きと逆へ切り返す候補は高くする（隅で左右の候補が入れ替わり続けるのを防ぐ）
        const turn = wrap(goalYaw - a.yaw);
        if (Math.abs(a.omega) > 0.15 && Math.abs(turn) > 0.3 && turn * a.omega < 0) cost += REVERSE_COST;
        let hit = 0;
        for (let s = 1; s <= STEPS && cost < best.cost; s++) {
          yaw += clamp(wrap(goalYaw - yaw), -omegaMax * h, omegaMax * h);
          elev += (goalElev - elev) * Math.min(1, 3.5 * h);
          const ce = Math.cos(elev);
          probe.x += Math.sin(yaw) * ce * v * h;
          probe.y += Math.sin(elev) * v * h;
          probe.z += Math.cos(yaw) * ce * v * h;
          if (a.walk) probe.y = tank.floorAt(probe.x, probe.z) + ground;
          const soon = (STEPS + 1 - s) / STEPS; // 近い時刻の当たりほど重い
          // 当たりは、体の中心（余白 0.3 体長）と鼻先（余白 0.1 体長）の 2 点で調べる
          nose.set(probe.x + Math.sin(yaw) * ce * reach, probe.y + Math.sin(elev) * reach, probe.z + Math.cos(yaw) * ce * reach);
          const pen = Math.max(tank.penetration(probe, margin, marginY), a.dive ? 0 : tank.penetration(nose, noseMargin));
          if (pen > 0) {
            cost += (4 + (60 * pen) / L) * soon;
            hit = Math.max(hit, soon);
          }
          // ほかの魚: 等速で進むと見なした予測位置との距離が、重なりの半径より近いほど高い
          const t = s * h;
          for (let k = 0; k < near.length; k++) {
            const b = near[k];
            const dx = probe.x - b.x - b.vx * t;
            const dy = a.walk ? 0 : probe.y - b.y - b.vy * t; // 歩く種は、真上から見た距離で比べる（体の中心の高さが種で違う）
            const dz = probe.z - b.z - b.vz * t;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 < b.r * b.r) cost += (a.kind.habitat === 'land' ? 4 : 1) * FISH_COST * (1 - Math.sqrt(d2) / b.r) * soon; // 恐竜は、互いをすり抜けない
          }
        }
        if (cost < best.cost) Object.assign(best, { i, elev: goalElev, cost, hit });
      }
    }
    return best;
  }

  /** ひれを半透明に描くか（軽くしたいときは false） */
  static setSoftFins(on) {
    FishActor.softFins = on;
  }
}
