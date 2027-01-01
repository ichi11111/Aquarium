// 水槽の設定（1 つの JSON）。保存は localStorage、共有は URL の #s= に入れる。
import { tuneFor } from './behaviors.js';
import { PRESETS, TANKS, FISH_KINDS, fits, ITEMS, SANDS, BACKDROPS, LIGHTS, ON_OFF, DUSTS, MAX_FISH, MAX_ITEMS } from './catalog.js';

const KEY = 'aquatank.state.v1';

/** 既定の水槽（初めて開いたときの水槽）＝ 大水槽 */
export function defaultState() {
  const p = PRESETS.find((x) => x.id === 'reef') ?? PRESETS[0];
  return {
    v: 1,
    scene: p.id, // 水槽の種類（PRESETS の id）
    ...structuredClone(part(p, p)), // 大きさ・砂・壁紙・置く物・生物（PRESETS の値）
    shafts: 'on',
    shadow: 'on',
    dust: 'none',
    light: 'day',
    bright: 1.0, // 明るさ 0.4〜1.6
    murk: 0, // 濁り 0〜1
    pace: 1.0, // 泳ぐ速さ 0.5〜1.5（巡航速度に掛ける倍率）
    saved: {}, // ほかの水槽の種類の控え（種類の id → 大きさ・砂・壁紙・置く物・生物）
    eco: 'on', // 生態系（捕食・逃避・繁殖・餓死）。on の間、魚の数は上限になる
  };
}

const num = (v, lo, hi, d) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const pick = (list, id, d) => (list.some((x) => x.id === id) ? id : d);

/** 読み込んだ値を、表にある id と範囲内の数だけに直す */
export function sanitize(raw) {
  const d = defaultState();
  if (!raw || typeof raw !== 'object') return d;
  // 種類が無い設定（旧版）は、大きさから種類を決める
  const scene = pick(PRESETS, raw.scene, raw.size === 'big' ? 'reef' : 'standard');
  const s = {
    v: 1,
    scene,
    ...part(raw, PRESETS.find((p) => p.id === scene) ?? d),
    shafts: pick(ON_OFF, raw.shafts, d.shafts),
    shadow: pick(ON_OFF, raw.shadow, d.shadow),
    dust: pick(DUSTS, raw.dust, d.dust),
    light: pick(LIGHTS, raw.light, d.light),
    bright: num(raw.bright, 0.4, 1.6, d.bright),
    murk: num(raw.murk, 0, 1, d.murk),
    pace: num(raw.pace, 0.5, 1.5, d.pace),
    eco: pick(ON_OFF, raw.eco, d.eco),
    saved: {},
  };
  // saved: ほかの水槽の種類の控え（種類の id → 大きさ・砂・壁紙・置く物・生物）
  for (const p of PRESETS) if (p.id !== s.scene && raw.saved?.[p.id]) s.saved[p.id] = part(raw.saved[p.id], p);
  // 旧版の other（大水槽 ⇔ ほかの水槽の、使っていない側の置く物）を控えへ移す
  if (Array.isArray(raw.other) && !raw.scene) {
    const p = PRESETS.find((x) => x.id === (s.scene === 'reef' ? 'standard' : 'reef'));
    s.saved[p.id] = part({ ...p, items: raw.other }, p);
  }
  return s;
}

/** 水槽の種類ごとに持つ部分（大きさ・砂・壁紙・置く物・生物） */
export function part(raw, d) {
  // 陸の水槽（恐竜の森）の種類は、大きさが決まっている。水の水槽の控え（旧版の「太古の森」）は使わず、表の値にする
  const tank = TANKS.find((t) => t.id === d.size);
  const land = !!tank?.land;
  if (land && raw !== d && raw.size !== d.size) return part(d, d);
  const s = { size: land ? d.size : pick(TANKS.filter((t) => !t.land), raw.size, d.size), sand: pick(SANDS, raw.sand, d.sand), backdrop: pick(BACKDROPS, raw.backdrop, d.backdrop), fish: {}, items: [] };
  let total = 0;
  for (const k of FISH_KINDS) {
    const f = raw.fish?.[k.id];
    if (!f || !fits(k, tank)) continue; // 陸の水槽には陸の種だけ、水の水槽には水の種だけ
    const n = Math.round(num(f.n, 0, Math.min(k.max, MAX_FISH - total), 0));
    if (n > 0) {
      s.fish[k.id] = { n, scale: num(f.scale, 0.3, 3, 1) };
      // 種ごとの値（速さ・代謝ほか）は、設定にあるものだけを通す
      for (const p of tuneFor(k)) if (f[p.key] != null) s.fish[k.id][p.key] = num(f[p.key], p.min, p.max, p.def);
      total += n;
    }
  }
  const items = (list) => (Array.isArray(list) ? list.slice(0, MAX_ITEMS) : []).filter((it) => ITEMS.some((x) => x.id === it?.id))
    .map((it) => ({ id: it.id, x: num(it.x, -2, 2, 0), z: num(it.z, -2, 2, 0), yaw: num(it.yaw, -7, 7, 0), s: num(it.s, 0.3, 5, 1) }));
  s.items = items(raw.items);
  return s;
}

// 数は小数 3 桁に丸めて、リンクを短くする
const encode = (s) => btoa(unescape(encodeURIComponent(JSON.stringify(s, (k, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v))))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const decode = (t) => JSON.parse(decodeURIComponent(escape(atob(t.replace(/-/g, '+').replace(/_/g, '/')))));

/** URL の #s= があればそれを、無ければ保存した水槽を、どちらも無ければ既定の水槽を返す */
export function loadState() {
  const m = /[#&]s=([0-9A-Za-z_-]+)/.exec(location.hash);
  if (m) {
    try {
      return sanitize(decode(m[1]));
    } catch {}
  }
  try {
    const t = localStorage.getItem(KEY);
    if (t) return sanitize(JSON.parse(t));
  } catch {}
  return defaultState();
}

export function saveState(s) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {}
}

/** いまの水槽を開く URL */
export function shareUrl(s) {
  const u = new URL(location.href);
  u.hash = 's=' + encode(s);
  return u.toString();
}

export const totalFish = (s) => Object.values(s.fish).reduce((a, f) => a + f.n, 0);
