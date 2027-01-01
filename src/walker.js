// 歩く個体（恐竜）。骨とクリップで動く個体（rig.js の RigActor）に、足が地面を滑らない歩行を足す。
//
// クリップを一定の速さで再生し、体を別の速さで動かすと、接地中の足が地面の上を滑る。ここでは次の 3 つで防ぐ（CLAUDE.md 5-11）:
//   1. 体の速さを、クリップから決める   … 歩きのクリップの「接地中の足が後ろへ動く速さ」を読み込み時に測り、
//                                          体の速さ ＝ Σ クリップの重み × その速さ × 再生の速さ とする（School は、この速さで体を進める）
//   2. 歩行の位相を、進んだ距離から決める … 歩行のクリップは 1 つの位相（0〜1）を共有し、位相を「実際に進んだ距離 ÷ 1 周期で進む距離」で進める。
//                                          壁や物で進めなかったときは、脚も進まない。歩きと走りを混ぜている間も、足の運びがそろう
//   3. 接地中の足を地面に固定する（IK） … 足が着いた瞬間の位置を覚え、離れるまで、脚の骨を回してその位置に保つ。
//                                          旋回・加減速・クリップの混合で残るずれを消す
import * as THREE from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { RIGS, RigActor, rigSource } from './rig.js';

const FADE = 0.45; // クリップを混ぜる時間 [s]
const RATE_TAU = 0.3; // 再生の速さの時定数 [s]
const WALK_RATE = [0.45, 1.35]; // 歩きのクリップの再生の速さの範囲
const RUN_RATE = [0.7, 1.25]; // 走りのクリップの再生の速さの範囲
const BITE_RATE = 1.0; // 噛みつきのクリップの再生の速さ
const REACH = 0.15; // 足を固定するために脚を動かせる距離の上限 [体長]。超えた分は、固定した位置をずらす
const RELEASE_TAU = 0.08; // 足が離れた後、ずれを 0 へ戻す時定数 [s]
const IK_ITER = 3; // 脚の骨を回す繰り返しの回数
const SAMPLE_FPS = 30; // 歩行のクリップを測るときの刻み [1/s]

const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();
const v3 = new THREE.Vector3();
const q1 = new THREE.Quaternion();
const q2 = new THREE.Quaternion();
const q3 = new THREE.Quaternion();

/**
 * 歩行のクリップを測る（種ごとに 1 回）。クリップは「その場歩き」で、体は動かない。
 * 足の骨の位置を 1 周期ぶん読み、足ごとに、接地の速さと「接地している刻み」を決める:
 *   接地       ＝ 高さが、最低 ＋ 振れ幅 × 0.3 より低い　かつ　後ろへ動いている（いちばん低い刻みでの速さの中央値 × 0.2 より速い）
 *   接地の速さ ＝ 接地の刻みでの、後ろへ動く速さの平均
 * 返す値（クリップ名 → ）: v 接地中の足が後ろへ動く速さの平均 [モデルの単位/s]　dur 周期 [s]　n 刻みの数
 *   planted[足][刻み] 接地か　off 1 本目の足が着く位相（クリップどうしの位相をそろえるのに使う）　duty 接地の割合
 */
function analyze(id, src) {
  const rig = RIGS[id];
  const model = clone(src.scene);
  const mixer = new THREE.AnimationMixer(model);
  const feet = rig.feet.map((f) => model.getObjectByName(f));
  // モデルの座標での進む向き（fit が yaw だけ回して +Z へ合わせる）
  const fwd = new THREE.Vector3(-Math.sin(rig.yaw), 0, Math.cos(rig.yaw));
  const out = {};
  for (const name of new Set(Object.values(rig.gaits))) {
    const clip = src.clips[name];
    if (!clip) continue;
    const action = mixer.clipAction(clip);
    action.play();
    const n = Math.max(16, Math.round(clip.duration * SAMPLE_FPS));
    const s = feet.map(() => new Float32Array(n)); // 前後の位置
    const h = feet.map(() => new Float32Array(n)); // 高さ
    for (let k = 0; k < n; k++) {
      action.time = (k / n) * clip.duration;
      mixer.update(0);
      model.updateMatrixWorld(true);
      feet.forEach((bone, j) => {
        v1.setFromMatrixPosition(bone.matrixWorld);
        s[j][k] = v1.dot(fwd);
        h[j][k] = v1.y;
      });
    }
    action.stop();
    const dt = clip.duration / n;
    let speed = 0, duty = 0;
    const planted = feet.map((_, j) => {
      const lo = Math.min(...h[j]), hi = Math.max(...h[j]);
      const back = new Float32Array(n); // 後ろへ動く速さ
      for (let k = 0; k < n; k++) back[k] = (s[j][(k + n - 1) % n] - s[j][(k + 1) % n]) / (2 * dt);
      const low = [...back].filter((b, k) => b > 0 && h[j][k] < lo + 0.2 * (hi - lo)).sort((a, b) => a - b);
      const mid = low.length ? low[low.length >> 1] : 0;
      const p = new Uint8Array(n);
      for (let k = 0; k < n; k++) p[k] = back[k] > 0.2 * mid && h[j][k] < lo + 0.3 * (hi - lo) ? 1 : 0;
      // 1 刻みだけの抜け・飛び出しをならす
      for (let k = 0; k < n; k++) if (p[(k + n - 1) % n] === p[(k + 1) % n]) p[k] = p[(k + 1) % n];
      // 接地の速さ ＝ 接地の間に足が後ろへ動いた距離 ÷ 接地の時間（速さにむらのあるクリップでも、1 歩の長さが合う）
      let count = 0, sum = 0;
      for (let k = 0; k < n; k++) {
        if (!p[k]) continue;
        count++;
        sum += back[k];
      }
      speed += count ? sum / count : 0;
      duty += count / n;
      return p;
    });
    let off = 0;
    for (let k = 0; k < n; k++) if (planted[0][k] && !planted[0][(k + n - 1) % n]) { off = k / n; break; }
    out[name] = { v: speed / feet.length, dur: clip.duration, n, planted, off, duty: duty / feet.length };
  }
  mixer.stopAllAction();
  return out;
}

/** 種 id の歩行のクリップを測った値（確認用にも使う） */
export function gaitOf(id) {
  const src = rigSource(id);
  return (src.gait ??= analyze(id, src));
}

export class Walker extends RigActor {
  /** 足の滑りの測定（確認用）。on を true にすると、接地中の足が動いた距離をためる: raw IK なし / fixed IK あり [m]、time 接地の時間の合計 [s] */
  static probe = { on: false, raw: 0, fixed: 0, time: 0, far: 0, by: {} };

  constructor(id, length, src) {
    super(id, length, src);
    const rig = this.rig;
    this.id = id;
    this.gait = gaitOf(id);
    this.unit = this.fit.scale.x; // モデルの単位 → m
    const walk = this.gait[rig.gaits.walk];
    this.walkSpeed = walk.v * this.unit; // 歩きのクリップを等速で再生したときの体の速さ [m/s]
    this.p.cruise = this.walkSpeed;
    this.nominal = this.walkSpeed;
    this.turnRadius = (rig.turnRadius ?? 0.5) * length; // 旋回の半径の下限 [m]（その場で回らない）
    // 足の裏から体の中心（object の原点）までの高さ [m]。モデルの y ＝ 0 が地面
    this.sole = -this.fit.position.y;
    this.phase = Math.random(); // 歩行の位相（0〜1）。歩行のクリップが共有する
    this.rate = 1; // 再生の速さ
    this.speed = 0; // 体の速さ [m/s]（生まれたときの倍率を掛ける前）
    // 重みは、止まった姿勢から始める
    for (const name in this.weights) this.weights[name] = name === 'idle' ? 1 : 0;
    this.clip = 'idle';
    this.loco = [...new Set(Object.values(rig.gaits))].filter((name) => this.actions[name]);
    for (const name of this.loco) this.actions[name].timeScale = 0; // 時刻は、位相から毎フレーム決める
    // 足: 固定する骨と、その上の脚の骨（chain 本）
    const model = this.mixer.getRoot();
    const depth = rig.chain ?? 2;
    this.feet = rig.feet.map((name) => {
      const bone = model.getObjectByName(name);
      const chain = [];
      for (let b = bone.parent; b && chain.length < depth; b = b.parent) chain.push({ bone: b, anim: b.quaternion.clone(), wrote: b.quaternion.clone() });
      return { bone, chain, locked: false, lock: new THREE.Vector3(), offset: new THREE.Vector3(), last: new THREE.Vector3(), seen: false };
    });
    this.moved = null; // 前のフレームの位置（進んだ距離を測る）
    this.#blend(0);
    this.#pose();
    this.mixer.update(0);
  }

  get currentSpeed() {
    return this.speed * this.object.scale.x;
  }

  /**
   * 重みを、選んだクリップは 1 へ、ほかは 0 へ動かす。歩行のクリップの重みから、次の 2 つを求める:
   *   per   再生の速さ 1 のときの体の速さ [m/s] ＝ Σ 重み × クリップの速さ（止まった姿勢・噛みつきの重みの分は 0）
   *   cycle 1m 進む間に進む位相 [1/m]           ＝ 周期の逆数の重みつき平均 ÷ per
   */
  #blend(dt) {
    const step = dt / FADE;
    let sum = 0;
    for (const name in this.weights) {
      const w = this.weights[name];
      this.weights[name] = w + THREE.MathUtils.clamp((name === this.clip ? 1 : 0) - w, -step, step);
      sum += this.weights[name];
    }
    for (const name in this.weights) {
      this.weights[name] /= sum;
      this.actions[name].setEffectiveWeight(this.weights[name]);
    }
    let loco = 0, freq = 0, per = 0;
    for (const name of this.loco) {
      loco += this.weights[name];
      freq += this.weights[name] / this.gait[name].dur;
      per += this.weights[name] * this.gait[name].v;
    }
    this.per = per * this.unit;
    this.cycle = this.per * loco > 1e-9 ? freq / (this.per * loco) : 0;
    this.speed = this.per * this.rate;
  }

  /** 歩行のクリップの時刻を、位相から決める */
  #pose() {
    for (const name of this.loco) {
      const g = this.gait[name];
      this.actions[name].time = ((this.phase + g.off) % 1) * g.dur * 0.9999;
    }
  }

  /** 状態と求められた速さから、クリップと再生の速さを選ぶ。体の速さ（currentSpeed）が決まる。骨は settle が動かす */
  update(dt) {
    const rig = this.rig;
    const want = this.drive ? Math.max(0, this.drive.speed) : 0;
    this.turn += ((this.drive ? this.drive.turnRate : 0) - this.turn) * Math.min(1, dt * 3);
    const scale = this.unit * this.object.scale.x;

    // クリップの選択。噛みつきは 1 回を最後まで再生する
    if (this.motion === 'bite' && this.actions.bite && this.biting <= 0) {
      this.actions.bite.reset();
      this.actions.bite.timeScale = BITE_RATE;
      this.biting = this.actions.bite.getClip().duration / BITE_RATE;
    }
    let name = 'idle';
    let range = WALK_RATE;
    if (this.biting > 0) {
      this.biting -= dt;
      name = 'bite';
    } else if (this.motion === 'hover' || this.motion === 'bite' || (want < 0.1 * this.walkSpeed && Math.abs(this.turn) < 0.05)) {
      name = 'idle'; // 向きを変えている間は、止まっていても歩きのクリップ（その場の足踏み）
    } else if (this.state === 'hunt' || this.state === 'flee') {
      name = this.state === 'hunt' ? rig.gaits.hunt : rig.gaits.run;
      range = RUN_RATE;
    } else {
      name = rig.gaits.walk;
    }
    this.clip = this.actions[name] ? name : 'idle';
    const g = this.gait[this.clip];
    if (g) {
      // 再生の速さ ＝ 求められた速さ ÷ クリップの速さ（範囲の外は、体の速さの方を合わせる）
      const goal = THREE.MathUtils.clamp(want / (g.v * scale), range[0], range[1]);
      this.rate += (goal - this.rate) * Math.min(1, dt / RATE_TAU);
    }
    this.#blend(dt);
  }

  /** 足 j が、いま接地しているか（クリップの重みでの多数決。止まった姿勢と噛みつきは、全部の足が接地） */
  #planted(j) {
    let vote = 0, all = 0;
    for (const name in this.weights) {
      const w = this.weights[name];
      const g = this.gait[name];
      all += w;
      vote += w * (g ? g.planted[j][Math.floor(((this.phase + g.off) % 1) * g.n) % g.n] : 1);
    }
    return vote > 0.5 * all;
  }

  /**
   * 足の固定。School が体の位置と向きを決めた後に呼ぶ。
   *   着いた瞬間: いまの足の位置（水平）を覚える
   *   接地中:     ずれ ＝ 覚えた位置 − クリップの足の位置。脚の骨を回して、足をずれの分だけ動かす
   *   離れた後:   ずれを時定数 RELEASE_TAU で 0 へ戻す
   */
  settle(dt) {
    // 歩行の位相を、実際に進んだ距離から進める（壁や物で進めなかった分は、脚も進めない）
    const o = this.object;
    let dist = this.speed * o.scale.x * dt;
    if (this.moved) {
      const along = (o.position.x - this.moved.x) * Math.sin(o.rotation.y) + (o.position.z - this.moved.z) * Math.cos(o.rotation.y);
      // その場で向きを変えた分も、足を運ぶ（回った角度 × 体長 × 0.3 を、進んだ距離とみなす）
      let dYaw = Math.abs(o.rotation.y - this.movedYaw);
      if (dYaw > Math.PI) dYaw = 2 * Math.PI - dYaw;
      dist = THREE.MathUtils.clamp(Math.max(along, dYaw * 0.3 * this.length * o.scale.x), 0, 3 * dist + 1e-5);
    }
    (this.moved ??= new THREE.Vector3()).copy(o.position);
    this.movedYaw = o.rotation.y;
    this.phase = (this.phase + (dist / o.scale.x) * this.cycle) % 1;
    this.#pose();
    this.mixer.update(dt);
    // 脚の骨を、クリップの値へ戻す（ミキサーは、値が変わった骨にだけ書く。前のフレームの IK が残るのを防ぐ）
    for (const f of this.feet) {
      for (const c of f.chain) {
        if (c.bone.quaternion.equals(c.wrote)) c.bone.quaternion.copy(c.anim);
        else c.anim.copy(c.bone.quaternion);
      }
    }
    this.object.updateMatrixWorld(true);
    const reach = REACH * this.length * this.object.scale.x;
    const probe = Walker.probe;
    for (let j = 0; j < this.feet.length; j++) {
      const f = this.feet[j];
      const p = v1.setFromMatrixPosition(f.bone.matrixWorld); // クリップの足の位置
      const planted = this.#planted(j);
      if (planted) {
        if (!f.locked || f.lock.distanceToSquared(p) > 9 * reach * reach) {
          // 着いた瞬間（と、置き直しで大きく離れたとき）
          if (f.locked) f.offset.set(0, 0, 0);
          f.lock.copy(p).add(f.offset);
          f.locked = true;
          f.seen = false;
        }
        f.offset.subVectors(f.lock, p);
        f.offset.y = 0;
        const len = f.offset.length();
        if (len > reach) {
          // 脚が届かない: 固定した位置を、届く所までずらす（この分だけ滑る）
          f.offset.multiplyScalar(reach / len);
          f.lock.copy(p).add(f.offset);
        }
      } else {
        f.locked = false;
        f.offset.multiplyScalar(Math.exp(-dt / RELEASE_TAU));
      }
      const by = probe.on ? (probe.by[this.id] ??= { raw: 0, fixed: 0, time: 0, sat: 0 }) : null;
      if (probe.on && planted && f.seen) {
        const d = Math.hypot(p.x - f.last.x, p.z - f.last.z);
        probe.raw += d;
        probe.time += dt;
        by.raw += d;
        by.time += dt;
        if (f.offset.length() > 0.999 * reach) by.sat += dt;
      }
      if (probe.on) f.last.copy(p);
      if (f.offset.lengthSq() > 1e-12) this.#reach(f, v2.copy(p).add(f.offset));
      if (probe.on && planted) {
        v3.setFromMatrixPosition(f.bone.matrixWorld);
        if (f.seen) {
          const d = Math.hypot(v3.x - f.shown.x, v3.z - f.shown.z);
          probe.fixed += d;
          by.fixed += d;
          probe.far = Math.max(probe.far, f.offset.length());
        }
        (f.shown ??= new THREE.Vector3()).copy(v3);
        f.seen = true;
      }
      for (const c of f.chain) c.wrote.copy(c.bone.quaternion);
    }
  }

  /** 脚の骨（足に近い順）を回して、足の骨を target へ動かす（CCD: 骨ごとに「骨 → 足」を「骨 → 目標」へ向ける回転を掛ける） */
  #reach(f, target) {
    for (let it = 0; it < IK_ITER; it++) {
      for (const c of f.chain) {
        const b = c.bone;
        const joint = v3.setFromMatrixPosition(b.matrixWorld);
        const toFoot = new THREE.Vector3().setFromMatrixPosition(f.bone.matrixWorld).sub(joint);
        const toGoal = new THREE.Vector3().copy(target).sub(joint);
        if (toFoot.lengthSq() < 1e-12 || toGoal.lengthSq() < 1e-12) continue;
        q1.setFromUnitVectors(toFoot.normalize(), toGoal.normalize()); // 世界の座標での回転
        b.getWorldQuaternion(q2);
        b.parent.getWorldQuaternion(q3).invert();
        b.quaternion.copy(q3.multiply(q1).multiply(q2));
        b.updateMatrixWorld(true);
      }
    }
  }
}

/** 個体を作る（loadRig の後で呼ぶ） */
export function createWalker(id, lengthCm) {
  return new Walker(id, lengthCm / 100, rigSource(id));
}
