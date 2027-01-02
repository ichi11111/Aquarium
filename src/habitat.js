// 生息域（Biotope3 の Habitat に当たる。CLAUDE.md 5-6）。個体が居られる範囲を、水槽の寸法・体長・種の生息域から決める。
//
//   可動領域 … ガラス・砂・水面から接触距離だけ内側の箱。全状態で守る。目標点・出現位置・出生位置もここから選ぶ
//   生息層   … ふだん居る深さの範囲（HABITATS の depth）。平常の状態（群れ・徘徊）だけで守る。捕食と逃避は外へ出てよい
//
// 守らせ方は 3 段:
//   1. 目標点を可動領域へ収める（clampTarget）
//   2. 希望方向から、境界へ近づく成分を除く（steer。Biotope3 の衝突回避と同じ速度射影）
//   3. 位置を制限する（confine。鼻先と尾の先がガラス・砂・水面の外へ出ない所まで）
import * as THREE from 'three';
import { HABITATS } from './catalog.js';

/** 境界との距離。単位は体長 */
export const AVOID = {
  wall: 0.5, // ガラスとの接触距離（この距離で、近づく成分をすべて除く。体の中心から鼻先までの長さと同じ）
  clear: 0.6, // 目的地・出現位置の、ガラスと置いた物からの距離（狭いすき間へ入って向きを変えられなくなるのを防ぐ）
  surface: 0.25, // 水面との接触距離（砂との接触距離は HABITATS の floor）
  margin: 0.6, // 回避を始める余白（ガラス）。接触距離 ＋ 余白より近いと、近づく成分を除き始める
  marginY: 0.4, // 回避を始める余白（砂・水面）
  band: 0.5, // 生息層の端の余白
  nose: 0.5, // 体の中心から鼻先・尾の先までの長さ
  side: 0.2, // ガラスと平行なときの、ガラスまでの最小距離
  thin: 0.12, // 水平なときの、砂・水面までの最小距離
  headOn: 0.05, // 正面衝突の判定（除いた後の長さがこれ未満）
};
const GAP = 0.003; // ガラスの内面からの隙間 [m]

const rand = (a, b) => a + Math.random() * (b - a);
/** 体の高さの半分 [m]。骨で動く個体（殻・尾扇で背が高い）だけが持つ。魚キットの魚は 0 */
const half = (a) => 0.5 * (a.actor.height ?? 0);
/**
 * 砂との接触距離 [m]: 生息域の値と、体の高さの半分 ＋ 0.05 × 体長 の大きい方。
 * 捕食の状態（a.dive）では、位置の制限と同じ値（AVOID.thin × 体長 か、体の高さの半分）まで縮める（砂の上の獲物へ口が届くように）
 */
const diveGap = (a) => Math.max(0.08 * a.len, 0.6 * half(a));
const floorGap = (a) => (a.dive && !HABITATS[a.kind.habitat].walk ? diveGap(a) : Math.max(HABITATS[a.kind.habitat].floor * a.len, half(a) + 0.05 * a.len));
/** 水面との接触距離 [m] */
const surfaceGap = (a) => Math.max(AVOID.surface * a.len, half(a) + 0.05 * a.len);
const clamp = THREE.MathUtils.clamp;
const first = new THREE.Vector3();

export class Habitat {
  #tank;

  constructor(tank) {
    this.#tank = tank;
  }

  /** 可動領域: 中心が居られる範囲 { x, z: 左右と前後の半幅, lo(x, z): 下端, hi: 上端 } */
  #box(a) {
    const { w, d, water } = this.#tank.dims;
    const c = Math.min(AVOID.wall * a.len, 0.45 * Math.min(w, d));
    return { x: w / 2 - c, z: d / 2 - c, floor: floorGap(a), hi: water - surfaceGap(a) };
  }

  /** 捕食の状態での、砂との接触距離 [m] */
  diveGap(a) {
    return diveGap(a);
  }

  /** 生息層の下端と上端 [m]（可動領域の中へ収めたもの） */
  band(a, x, z) {
    const { water } = this.#tank.dims;
    const b = this.#box(a);
    const [d0, d1] = HABITATS[a.kind.habitat].depth;
    const lo = Math.min(Math.max(d0 * water, this.#tank.floorAt(x, z) + b.floor), b.hi);
    if (HABITATS[a.kind.habitat].walk) return [lo, lo]; // 歩く種: 砂から一定の高さだけ
    return [lo, Math.max(lo, Math.min(d1 * water, b.hi))];
  }

  /** 目標点を可動領域へ収める */
  clampTarget(a, p) {
    const b = this.#box(a);
    p.x = clamp(p.x, -b.x, b.x);
    p.z = clamp(p.z, -b.z, b.z);
    const lo = this.#tank.floorAt(p.x, p.z) + b.floor;
    p.y = HABITATS[a.kind.habitat].walk ? lo : clamp(p.y, Math.min(lo, b.hi), b.hi);
    return p;
  }

  /** 点 p のまわりが空いているか（ガラスと置いた物から clear、砂と水面から接触距離） */
  #free(a, p) {
    const { w, d } = this.#tank.dims;
    return this.#tank.penetration(p, Math.min(AVOID.clear * a.len, 0.4 * Math.min(w, d)), floorGap(a)) === 0;
  }

  /** 生息層の中で、置いた物に当たらない 1 点を選ぶ（出現位置・目的地） */
  randomPoint(a, out) {
    const { w, d } = this.#tank.dims;
    const m = Math.min(a.len * 0.7, 0.4 * Math.min(w, d));
    for (let i = 0; i < 20; i++) {
      out.set(rand(-w / 2 + m, w / 2 - m), 0, rand(-d / 2 + m, d / 2 - m));
      const [lo, hi] = this.band(a, out.x, out.z);
      out.y = rand(lo, hi);
      if (this.#free(a, out)) break;
    }
    return out;
  }

  /** 点 c の近く（半径 r 以内）で、可動領域の中の、置いた物に当たらない 1 点を選ぶ（出生位置） */
  pointNear(a, c, r0, r1, out) {
    for (let i = 0; i < 12; i++) {
      const ang = rand(0, Math.PI * 2);
      const r = rand(r0, r1);
      out.set(c.x + Math.cos(ang) * r, c.y + rand(-0.3, 0.3) * r, c.z + Math.sin(ang) * r);
      this.clampTarget(a, out);
      if (this.#free(a, out)) return out;
    }
    return this.randomPoint(a, out);
  }

  /**
   * 希望方向 u（長さ 1）から、境界へ近づく成分を除く。接線の成分が残るので、境界に沿う向きへ曲がる。
   * 境界ごとに: 距離 r が 接触距離 c ＋ 余白 m より近いとき、除く割合 w = min((c ＋ m − r) ÷ m, 1) で、近づく成分を除く。
   * calm（平常の状態）のときは、生息層の端も境界に加える。
   * 正面衝突で接線の成分が残らないときは、元の向きの右（水平）へ向ける。それも塞がっていれば左へ
   */
  steer(a, u, calm) {
    first.copy(u);
    this.#remove(a, u, calm);
    for (const side of [1, -1]) {
      if (u.lengthSq() >= AVOID.headOn * AVOID.headOn) break;
      u.set(-first.z * side, 0, first.x * side);
      if (u.lengthSq() < 1e-6) u.set(Math.cos(a.yaw) * side, 0, -Math.sin(a.yaw) * side);
      u.normalize();
      this.#remove(a, u, calm);
    }
    if (u.lengthSq() < 1e-8) u.copy(first);
    return u.normalize();
  }

  #remove(a, u, calm) {
    const { w, d, water } = this.#tank.dims;
    const L = a.len;
    const p = a.pos;
    const c = Math.min(AVOID.wall * L, 0.45 * Math.min(w, d));
    const m = AVOID.margin * L;
    const floor = this.#tank.floorAt(p.x, p.z);
    // 軸ごとに、正の向きの境界と負の向きの境界。r: 境界までの距離、c: 接触距離、m: 余白
    const cut = (axis, sign, r, c, m) => {
      if (r >= c + m) return;
      const k = m > 0 ? Math.min((c + m - r) / m, 1) : 1;
      const v = u[axis] * sign; // 境界へ向かう成分（正なら近づいている）
      if (v > 0) u[axis] -= k * v * sign;
    };
    cut('x', 1, w / 2 - p.x, c, m);
    cut('x', -1, w / 2 + p.x, c, m);
    cut('z', 1, d / 2 - p.z, c, m);
    cut('z', -1, d / 2 + p.z, c, m);
    cut('y', -1, p.y - floor, floorGap(a), (a.dive ? AVOID.thin : AVOID.marginY) * L);
    cut('y', 1, water - p.y, surfaceGap(a), AVOID.marginY * L);
    if (calm) {
      const [lo, hi] = this.band(a, p.x, p.z);
      cut('y', -1, p.y - lo, 0, AVOID.band * L);
      cut('y', 1, hi - p.y, 0, AVOID.band * L);
    }
  }

  /**
   * 位置の制限（最後の守り）。鼻先と尾の先（中心 ± 0.5 × 体長 × 向き）が、ガラス・砂・水面の外へ出ない所まで戻す。
   * 置いた物に入っていたら上へ押し出す（0.08 m/s まで）。位置を動かしたら true
   */
  confine(a, dt) {
    const { w, d, water } = this.#tank.dims;
    const L = a.len;
    const p = a.pos;
    const ce = Math.cos(a.elev);
    const reach = AVOID.nose * L;
    const mx = Math.min(Math.max(AVOID.side * L, reach * Math.abs(Math.sin(a.yaw) * ce)) + GAP, w / 2);
    const mz = Math.min(Math.max(AVOID.side * L, reach * Math.abs(Math.cos(a.yaw) * ce)) + GAP, d / 2);
    // 背の高い体（殻・尾扇）は、体の高さの半分も足す
    // 捕食の状態では、鼻先の分を数えない（頭を下げたまま、砂の上の獲物まで下りる。2027-01-03）
    const my = a.dive ? diveGap(a) : Math.max(AVOID.thin * L, reach * Math.abs(Math.sin(a.elev)) + half(a) * ce);
    const x = clamp(p.x, -w / 2 + mx, w / 2 - mx);
    const z = clamp(p.z, -d / 2 + mz, d / 2 - mz);
    const top = water - my;
    if (HABITATS[a.kind.habitat].walk) {
      // 歩く種: 高さは砂の面から決まる（制限で動いたとは数えない）
      let moved = x !== p.x || z !== p.z;
      p.set(x, this.#tank.floorAt(x, z) + floorGap(a), z);
      if (this.#tank.land) {
        // 陸: 池・幹・大岩の中へは進まない（入る前の位置に留める。先読みで避けきれなかったときだけ働く）
        const inside = this.#tank.penetration(p, 0, 0) > 0;
        if (inside && a.safe) {
          p.copy(a.safe);
          moved = true;
        } else if (!inside) (a.safe ??= p.clone()).copy(p);
      }
      return moved;
    }
    const y = clamp(p.y, Math.min(this.#tank.floorAt(x, z) + my, top), top);
    const moved = x !== p.x || y !== p.y || z !== p.z;
    p.set(x, y, z);
    const pen = this.#tank.penetration(p, 0);
    if (pen > 0) p.y = Math.min(p.y + Math.min(pen, 0.08 * dt), top);
    return moved || pen > 0;
  }
}
