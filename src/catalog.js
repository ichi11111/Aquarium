// 選択肢の表（水槽・魚・置く物・砂・壁紙・照明）。追加はここへ 1 行足す。
import { Hunt, Flee, Flock, Rest, Wander } from './behaviors.js';
import { BUILD } from './build.js';

/** 大水槽の最初のレイアウト（岩・珊瑚・礁の生き物・海藻・水草）。x は左右、z は前後（負が奥）[m] */
const BIG_LAYOUT = [
  // 岩: 左奥と右奥の大岩、そのまわりの小さい岩
  { id: 'r0', x: -1.1, z: -0.6, yaw: 0.3, s: 1.25 }, { id: 'r0', x: 1.2, z: -0.72, yaw: 2.5, s: 1.0 },
  { id: 'k3', x: -0.2, z: -0.8, yaw: 1.2, s: 1.8 }, { id: 'r2', x: 0.4, z: -0.95, yaw: 0.8, s: 2.4 },
  { id: 'r1', x: 0.55, z: 0.3, yaw: 2.0, s: 1.5 }, { id: 'r3', x: -1.6, z: 0.4, yaw: 0.5, s: 2.5 },
  // 珊瑚: 岩のまわりに、種類の違う群体を寄せて置く（枝状は奥、脳状とテーブル状は手前）
  { id: 'coral_branch_c', x: -0.45, z: -0.12, yaw: 0.4, s: 1.1 }, { id: 'coral_branch_a', x: 1.62, z: -0.12, yaw: 2.0, s: 1.2 },
  { id: 'coral_branch_b', x: 0.1, z: -0.42, yaw: 1.0, s: 1.3 }, { id: 'coral_branch_a', x: -0.78, z: -0.18, yaw: 4.1, s: 0.9 },
  { id: 'coral_branch_b', x: -0.28, z: 0.12, yaw: 2.6, s: 1.0 }, { id: 'coral_branch_c', x: 0.72, z: -0.42, yaw: 3.3, s: 0.85 },
  { id: 'coral_branch_b', x: 1.38, z: 0.1, yaw: 0.2, s: 1.1 }, { id: 'coral_branch_a', x: -1.75, z: -0.42, yaw: 1.4, s: 1.0 },
  { id: 'coral_table_b', x: 0.95, z: -0.15, yaw: 0.7, s: 1.2 }, { id: 'coral_table_a', x: -1.62, z: -0.05, yaw: 2.6, s: 1.1 },
  { id: 'coral_table_a', x: 0.28, z: -0.08, yaw: 5.0, s: 0.8 },
  { id: 'coral_brain_a', x: -0.15, z: 0.42, yaw: 0, s: 1.1 }, { id: 'coral_brain_b', x: 1.3, z: 0.5, yaw: 1.5, s: 0.9 },
  { id: 'coral_brain_a', x: -0.95, z: 0.5, yaw: 2.2, s: 0.75 }, { id: 'coral_brain_b', x: -1.3, z: 0.1, yaw: 0.6, s: 0.7 },
  // 礁の生き物
  { id: 'seafan', x: -0.4, z: -1.0, yaw: 0.2, s: 1.4 }, { id: 'seafan', x: 1.8, z: -0.9, yaw: -0.4, s: 1.2 },
  { id: 'sponge', x: 0.5, z: -0.55, yaw: 0.9, s: 1.1 }, { id: 'sponge', x: -1.8, z: -0.8, yaw: 2.4, s: 1.3 },
  { id: 'anemone_a', x: 0.3, z: 0.62, yaw: 0, s: 1.0 }, { id: 'anemone_b', x: -0.62, z: 0.22, yaw: 1.1, s: 1.0 },
  { id: 'anemone_a', x: 1.72, z: 0.3, yaw: 2.0, s: 0.8 },
  { id: 'starfish', x: 0.9, z: 0.8, yaw: 0.6, s: 1.2 }, { id: 'starfish', x: -1.2, z: 0.88, yaw: 2.1, s: 1.0 },
  { id: 'urchin', x: 1.6, z: 0.82, yaw: 0, s: 1.0 }, { id: 'urchin', x: -0.1, z: 0.85, yaw: 0, s: 0.9 },
  // 海藻と水草: 奥のガラスの前
  { id: 'kelp', x: -1.78, z: -1.05, yaw: 0.3, s: 1.3 }, { id: 'kelp', x: -0.1, z: -1.12, yaw: 1.7, s: 1.45 },
  { id: 'kelp', x: 0.8, z: -1.08, yaw: 2.9, s: 1.2 }, { id: 'kelp', x: 1.85, z: -1.08, yaw: 0.9, s: 1.1 },
  { id: 'vallis', x: -0.9, z: -1.1, yaw: 0, s: 1.5 }, { id: 'vallis', x: 1.4, z: -1.1, yaw: 1.3, s: 1.4 },
];

/** 水槽の寸法 [m]。w 幅・d 奥行き・h ガラスの高さ・water 水位 */
export const TANKS = [
  // 大水槽: Biotope3 の世界（16 × 16m・水位 6m）にならった、奥行きと深さのある水槽。どの辺も 5.1m まで（water.js の packTank）
  { id: 'big', ja: '400cm（400×250×160）', w: 4.0, d: 2.5, h: 1.6, water: 1.5 },
  { id: '180', ja: '180cm（180×62×80）', w: 1.8, d: 0.62, h: 0.8, water: 0.74 },
  { id: '120', ja: '120cm（120×45×45）', w: 1.2, d: 0.45, h: 0.45, water: 0.41 },
  { id: '90', ja: '90cm（90×45×45）', w: 0.9, d: 0.45, h: 0.45, water: 0.41 },
  { id: '60', ja: '60cm（60×30×36）', w: 0.6, d: 0.3, h: 0.36, water: 0.33 },
  // 陸の水槽（恐竜の森）: land は環境の id（land.js の LANDS）。環境 16 × 10 × 8m を 0.25 倍で置く。h は地表から上端まで、water は生き物が居られる高さの上限。
  // 水槽選択の「太古の森」だけが使う（「水槽」タブのサイズには出さない）
  { id: 'dino', ja: '恐竜の森（400×250×200）', w: 4.0, d: 2.5, h: 1.8, water: 1.7, land: 'dinotank' },
  { id: 'valley', ja: '恐竜の谷（400×250×200）', w: 4.0, d: 2.5, h: 1.8, water: 1.7, land: 'valley' },
];

/**
 * 泳ぎ方の型。
 * acts: ペースの割合（slow 低速・cruise 巡航・run 疾走・hover 定位）。平常の状態（群れ・徘徊）で使う
 * school: 群れの重み（sep 分離・ali 整列・coh 結合・range 見える範囲 [体長]）
 * turn: 旋回の角速度の上限 [rad/s]　tau: 角速度の時定数 [s]
 */
export const STYLES = {
  school: { acts: { slow: 0.1, cruise: 0.8, run: 0.1, hover: 0 }, school: { sep: 1.4, ali: 1.2, coh: 1.0, range: 7 }, turn: 1.6, tau: 0.22 },
  loose: { acts: { slow: 0.35, cruise: 0.3, run: 0.05, hover: 0.3 }, school: { sep: 1.4, ali: 0.3, coh: 0.35, range: 6 }, turn: 1.3, tau: 0.3 },
  bottom: { acts: { slow: 0.25, cruise: 0.08, run: 0.02, hover: 0.65 }, school: { sep: 1.4, ali: 0, coh: 0, range: 0 }, turn: 1.1, tau: 0.32 },
  // 漂う（シーラカンス・オウムガイ）: ゆっくり進み、よく止まる。旋回も遅い
  drift: { acts: { slow: 0.45, cruise: 0.25, run: 0, hover: 0.3 }, school: { sep: 1.4, ali: 0, coh: 0, range: 0 }, turn: 0.7, tau: 0.5 },
  // 這う（サンヨウチュウ・ハルキゲニア）: 砂の上をゆっくり歩き、よく止まる
  crawl: { acts: { slow: 0.4, cruise: 0.35, run: 0, hover: 0.25 }, school: { sep: 1.4, ali: 0, coh: 0, range: 0 }, turn: 0.9, tau: 0.4 },
  // 歩く（恐竜）: 歩きと立ち止まりを繰り返す。旋回の角速度は、速さ ÷ 旋回の半径でも制限する（walker.js）
  walk: { acts: { slow: 0.35, cruise: 0.4, run: 0, hover: 0.25 }, school: { sep: 1.4, ali: 0, coh: 0, range: 0 }, turn: 1.2, tau: 0.5 },
  // 群れで歩く（コンプソグナトゥス）
  pack: { acts: { slow: 0.3, cruise: 0.45, run: 0, hover: 0.25 }, school: { sep: 1.4, ali: 0.5, coh: 0.6, range: 5 }, turn: 1.6, tau: 0.35 },
};

/**
 * 生息域。可動領域（ガラス・砂・水面からの距離）は全種で共通の式（habitat.js）で、ここは種ごとに違う値だけを持つ。
 * depth: 生息層（ふだん居る深さの範囲。水位に対する割合。0 が砂）
 * floor: 砂との接触距離 [体長]
 * walk: true なら砂の上を歩く。計算上の位置（体の中心）を砂から floor × 体長の高さに保ち、表示だけ砂の面へ下ろす（school.js）
 */
export const HABITATS = {
  upper: { ja: '表層〜中層', depth: [0.3, 0.9], floor: 0.25 },
  middle: { ja: '中層〜底層', depth: [0.12, 0.8], floor: 0.25 },
  bottom: { ja: '底層', depth: [0.03, 0.22], floor: 0.15 },
  floor: { ja: '砂の上（歩行）', depth: [0, 0], floor: 0.4, walk: true },
  land: { ja: '陸（歩行）', depth: [0, 0], floor: 0.1, walk: true }, // 陸の水槽の地面。体の中心の高さは、体の高さの半分から決まる
};

/** ペースごとの速度倍率（巡航速度に対する）と継続時間 [s] */
export const ACTS = {
  slow: { speed: 0.55, time: [3, 8] },
  cruise: { speed: 1.0, time: [4, 12] },
  run: { speed: 1.6, time: [1.2, 3] },
  hover: { speed: 0, time: [2, 7] },
};

/**
 * 魚。id は魚キット（kit/fish）の id か、骨で動く自作の種（rig.js の RIGS）の id。max は 1 種の上限。
 * style: 泳ぎ方の型　habitat: 生息域
 * behaviors: 行動則（優先度順。上から評価して、最初に成立した状態になる）
 * prey: 獲物の種（あれば肉食。無ければ捕食しない種）
 * scale: 追加したときの体長の倍率（省くと 1）
 */
export const FISH_KINDS = [
  { id: 'maiwashi', group: '海水魚', style: 'school', habitat: 'upper', max: 60, scale: 0.8, behaviors: [Flee(), Flock(), Wander()] },
  { id: 'aji', group: '海水魚', style: 'school', habitat: 'upper', max: 40, scale: 0.35, behaviors: [Flee(), Flock(), Wander()] },
  { id: 'saba', group: '海水魚', style: 'school', habitat: 'upper', max: 30, prey: ['maiwashi', 'aji'], behaviors: [Flee(), Hunt(), Flock(), Wander()] },
  { id: 'buri', group: '海水魚', style: 'school', habitat: 'upper', max: 10, prey: ['maiwashi', 'aji', 'saba'], behaviors: [Hunt(), Flock(), Wander()] },
  { id: 'madai', group: '海水魚', style: 'loose', habitat: 'middle', max: 10, scale: 0.4, behaviors: [Wander()] },
  { id: 'kurodai', group: '海水魚', style: 'loose', habitat: 'middle', max: 10, behaviors: [Wander()] },
  { id: 'mebaru', group: '海水魚', style: 'bottom', habitat: 'bottom', max: 10, prey: ['maiwashi', 'aji', 'kakurekumanomi'], behaviors: [Hunt({ speed: 2 }), Rest(), Wander()] },
  { id: 'kasago', group: '海水魚', style: 'bottom', habitat: 'bottom', max: 10, scale: 0.8, prey: ['maiwashi', 'aji', 'kakurekumanomi', 'nanyouhagi'], behaviors: [Hunt({ speed: 2 }), Rest(), Wander()] },
  { id: 'kakurekumanomi', group: '熱帯海水魚', style: 'loose', habitat: 'middle', max: 20, behaviors: [Flee(), Wander()] },
  { id: 'nanyouhagi', group: '熱帯海水魚', style: 'loose', habitat: 'middle', max: 12, behaviors: [Flee(), Wander()] },
  { id: 'ayu', group: '淡水魚', style: 'school', habitat: 'upper', max: 30, behaviors: [Flock(), Wander()] },
  { id: 'medaka', group: '淡水魚', style: 'school', habitat: 'upper', max: 60, behaviors: [Flee(), Flock(), Wander()] },
  { id: 'nishikigoi', group: '淡水魚', style: 'loose', habitat: 'middle', max: 8, behaviors: [Wander()] },
  { id: 'neontetra', group: '熱帯淡水魚', style: 'school', habitat: 'upper', max: 80, behaviors: [Flee(), Flock(), Wander()] },
  { id: 'cardinal', group: '熱帯淡水魚', style: 'school', habitat: 'upper', max: 80, behaviors: [Flee(), Flock(), Wander()] },
  { id: 'angelfish', group: '熱帯淡水魚', style: 'loose', habitat: 'middle', max: 12, prey: ['neontetra', 'cardinal', 'medaka'], behaviors: [Hunt(), Rest(), Wander()] },
  // 自作の生き物（骨とクリップで動く。モデルと動きは rig.js）。食性は Biotope3 の定義にならう
  { id: 'coelacanth', group: '古代の海', style: 'drift', habitat: 'middle', max: 4, prey: ['maiwashi', 'aji', 'nautilus', 'ammonite'], behaviors: [Hunt({ speed: 2.5, reach: 0.15 }), Rest(), Wander()] },
  { id: 'anomalocaris', group: '古代の海', style: 'loose', habitat: 'middle', max: 4, scale: 0.9, prey: ['maiwashi', 'aji', 'ammonite'], behaviors: [Hunt({ speed: 2, reach: 0.15 }), Rest(), Wander()] },
  // アンプレクトベルア: 食性は Biotope3 の定義（イワシ・サンヨウチュウ）にアジを足す
  { id: 'amplectobelua', group: '古代の海', style: 'loose', habitat: 'middle', max: 4, scale: 0.8, prey: ['maiwashi', 'aji', 'trilobite'], behaviors: [Hunt({ speed: 2, reach: 0.15 }), Rest(), Wander()] },
  { id: 'nautilus', group: '古代の海', style: 'drift', habitat: 'middle', max: 10, behaviors: [Flee(), Wander()] },
  // オパビニア: 吻でサンヨウチュウを掴む復元にならい、獲物は砂の上の 2 種
  { id: 'opabinia', group: '古代の海', style: 'loose', habitat: 'middle', max: 4, scale: 1.2, prey: ['trilobite'], behaviors: [Hunt({ speed: 2, reach: 0.2 }), Rest(), Wander()] },
  { id: 'ammonite', group: '古代の海', style: 'drift', habitat: 'middle', max: 10, behaviors: [Flee(), Wander()] },
  { id: 'trilobite', group: '古代の海', style: 'crawl', habitat: 'floor', max: 12, behaviors: [Flee(), Wander()] },
  { id: 'hallucigenia', group: '古代の海', style: 'crawl', habitat: 'floor', max: 10, behaviors: [Flee(), Wander()] },
  // 恐竜（陸の水槽「太古の森」だけ）。食性は Biotope3 の恐竜の森と同じ。体の大きさの比は、Biotope3 と同じく実物より縮めてある
  // preyRatio: 捕食できる獲物の体長の上限（省くと ENERGY.preyRatio）　bite: 噛みつき 1 回で獲物から減らす量（省くと ENERGY.bite）
  // land: その種を置ける陸の環境（TANKS の land）。太古の森の 4 種はゲームの素材、恐竜の谷の 4 種は自作のモデル（MyApps/3DModel/DinoOwn）
  { id: 'triceratops', group: '恐竜', style: 'walk', habitat: 'land', land: 'dinotank', max: 6, behaviors: [Flee({ speed: 3 }), Wander()] },
  { id: 'brachiosaurus', group: '恐竜', style: 'walk', habitat: 'land', land: 'dinotank', max: 3, behaviors: [Wander()] },
  { id: 'compsognathus', group: '恐竜', style: 'pack', habitat: 'land', land: 'dinotank', max: 6, prey: ['triceratops'], preyRatio: 2, bite: 25, behaviors: [Hunt({ speed: 3 }), Rest(), Flock(), Wander()] },
  { id: 'tyrannosaurus', group: '恐竜', style: 'walk', habitat: 'land', land: 'dinotank', max: 2, prey: ['triceratops'], bite: 50, behaviors: [Hunt({ speed: 4, reach: 0.1 }), Rest(), Wander()] },
  { id: 'tricera', group: '恐竜', style: 'walk', habitat: 'land', land: 'valley', max: 6, behaviors: [Flee({ speed: 3 }), Wander()] },
  { id: 'brachio', group: '恐竜', style: 'walk', habitat: 'land', land: 'valley', max: 3, behaviors: [Wander()] },
  { id: 'compy', group: '恐竜', style: 'pack', habitat: 'land', land: 'valley', max: 6, prey: ['tricera'], preyRatio: 2, bite: 25, behaviors: [Hunt({ speed: 3 }), Rest(), Flock(), Wander()] },
  { id: 'rex', group: '恐竜', style: 'walk', habitat: 'land', land: 'valley', max: 2, prey: ['tricera'], bite: 50, behaviors: [Hunt({ speed: 4, reach: 0.1 }), Rest(), Wander()] },
].filter((k) => !BUILD.exclude.includes(k.id)); // 公開版は、公開できない素材の種を外す（build.js）
export const MAX_FISH = 160;

/** 置く物。id は小物キット（kit/objects）の id。own: true は自作の物（models/objects。tools/export_items.py）。solid な物は魚が避ける */
export const ITEMS = [
  { id: 'r0', group: '石', ja: '黒い大岩', solid: true },
  { id: 'r1', group: '石', ja: '平たい岩', solid: true },
  { id: 'r2', group: '石', ja: '丸い岩', solid: true },
  { id: 'r3', group: '石', ja: '角ばった岩', solid: true },
  { id: 'k1', group: '石', ja: '風山石 1', solid: true },
  { id: 'k2', group: '石', ja: '風山石 2', solid: true },
  { id: 'k3', group: '石', ja: '風山石 3', solid: true },
  { id: 'k4', group: '石', ja: '風山石 4', solid: true },
  { id: 'k5', group: '石', ja: '風山石 5', solid: true },
  { id: 'w1', group: '流木', ja: '枝流木', solid: true },
  { id: 'w2', group: '流木', ja: '太い流木（Y 字）', solid: true },
  { id: 'w3', group: '流木', ja: '太い流木（S 字）', solid: true },
  { id: 'sword', group: '水草', ja: 'アマゾンソード' },
  { id: 'swordUp', group: '水草', ja: 'アマゾンソード（立つ）' },
  { id: 'vallis', group: '水草', ja: 'バリスネリア' },
  { id: 'rotala', group: '水草', ja: 'ロタラ' },
  { id: 'ludwigia', group: '水草', ja: 'ルドウィジア・ルビン' },
  { id: 'hygro', group: '水草', ja: 'ハイグロフィラ' },
  { id: 'crypt', group: '水草', ja: 'クリプトコリネ' },
  { id: 'anubias', group: '水草', ja: 'アヌビアス・ナナ' },
  { id: 'fern', group: '水草', ja: 'ミクロソリウム' },
  { id: 'moss', group: '水草', ja: 'ウィローモス' },
  { id: 'hair', group: '下草', ja: 'ショートヘアーグラス' },
  { id: 'hc', group: '下草', ja: 'キューバパールグラス' },
  { id: 'montecarlo', group: '下草', ja: 'ニューラージパールグラス' },
  // 自作の物: Biotope3 の環境「珊瑚礁」（MyApps/3DModel/ReefEnvironment/Reef.blend）の部品
  // detail: 表面の細かい粒（莢）。size 模様 1 枚の長さ [m]・bump 凹凸の強さ・tint 粒の明暗の強さ（tank.js の addDetail）
  // sway: 水の流れでの揺れ幅 [m]（先端。根元は動かない）
  { id: 'coral_branch_a', group: '珊瑚', ja: '枝状の珊瑚（鹿角状）', solid: true, own: true, detail: { size: 0.03, bump: 0.9, tint: 0.3 } },
  { id: 'coral_branch_b', group: '珊瑚', ja: '枝状の珊瑚（指状）', solid: true, own: true, detail: { size: 0.03, bump: 0.9, tint: 0.3 } },
  { id: 'coral_branch_c', group: '珊瑚', ja: '枝状の珊瑚（青紫）', solid: true, own: true, detail: { size: 0.03, bump: 0.9, tint: 0.3 } },
  { id: 'coral_brain_a', group: '珊瑚', ja: '脳状の珊瑚（緑の谷）', solid: true, own: true, detail: { size: 0.025, bump: 0.3, tint: 0.12 } },
  { id: 'coral_brain_b', group: '珊瑚', ja: '脳状の珊瑚（黄土色）', solid: true, own: true, detail: { size: 0.025, bump: 0.3, tint: 0.12 } },
  { id: 'coral_table_a', group: '珊瑚', ja: 'テーブル状の珊瑚（褐色）', solid: true, own: true, detail: { size: 0.02, bump: 0.45, tint: 0.18 } },
  { id: 'coral_table_b', group: '珊瑚', ja: 'テーブル状の珊瑚（灰緑）', solid: true, own: true, detail: { size: 0.02, bump: 0.45, tint: 0.18 } },
  { id: 'seafan', group: '礁の生き物', ja: 'ウミウチワ', own: true, sway: 0.006 },
  { id: 'sponge', group: '礁の生き物', ja: '海綿', solid: true, own: true, detail: { size: 0.05, bump: 0.8, tint: 0.3 } },
  { id: 'anemone_a', group: '礁の生き物', ja: 'イソギンチャク（桃色の先）', own: true, sway: 0.007 },
  { id: 'anemone_b', group: '礁の生き物', ja: 'イソギンチャク（緑の先）', own: true, sway: 0.008 },
  { id: 'starfish', group: '礁の生き物', ja: 'ヒトデ', own: true, detail: { size: 0.015, bump: 0.6, tint: 0.2 } },
  { id: 'urchin', group: '礁の生き物', ja: 'ウニ', own: true },
  { id: 'kelp', group: '海藻', ja: 'ケルプ', own: true, sway: 0.035 },
];
export const MAX_ITEMS = 60;

export const SANDS = [
  { id: 'coral_sand', ja: 'サンゴ砂' },
  { id: 'river_sand', ja: '川砂' },
];

/**
 * 壁紙（後ろのガラスに貼る面）。
 * scene: 景色の壁紙（backdrop.js の SCENES の名前。小物キットを並べて描画する）
 * top・bot: 色の壁紙の上端と下端の色（sRGB 0〜1）
 */
export const BACKDROPS = [
  { id: 'none', ja: 'なし' },
  { id: 'plants', ja: '水草の森（景色）', scene: 'plants' },
  { id: 'rocks', ja: '岩組み（景色）', scene: 'rocks' },
  { id: 'wood', ja: '流木の森（景色）', scene: 'wood' },
  { id: 'navy', ja: '紺', top: [0.02, 0.06, 0.2], bot: [0.0, 0.01, 0.05] },
  { id: 'blue', ja: '青のグラデーション', top: [0.1, 0.45, 0.8], bot: [0.01, 0.08, 0.25] },
  { id: 'aqua', ja: '白と青', top: [0.75, 0.9, 0.98], bot: [0.12, 0.45, 0.75] },
  { id: 'green', ja: '緑のグラデーション', top: [0.25, 0.6, 0.35], bot: [0.02, 0.14, 0.08] },
  { id: 'amber', ja: 'アンバー', top: [0.75, 0.55, 0.25], bot: [0.15, 0.08, 0.02] },
  { id: 'black', ja: '黒', top: [0.01, 0.01, 0.012], bot: [0.0, 0.0, 0.0] },
];

/** あり・なしの選択（光の筋・影・生態系） */
export const ON_OFF = [
  { id: 'on', ja: 'あり' },
  { id: 'off', ja: 'なし' },
];

/** 水中の粒。n は水 1 立方メートルあたりの数 */
export const DUSTS = [
  { id: 'none', ja: 'なし', n: 0 },
  { id: 'few', ja: '少し', n: 1500 },
  { id: 'many', ja: '多い', n: 5000 },
];

/** 光の色。color は照明の色、water は水の色（濁りの色） */
export const LIGHTS = [
  { id: 'day', ja: '昼の白', color: [1.0, 0.98, 0.94], water: [0.42, 0.62, 0.7] },
  { id: 'cool', ja: '青白い', color: [0.82, 0.92, 1.0], water: [0.3, 0.52, 0.72] },
  { id: 'warm', ja: '電球色', color: [1.0, 0.84, 0.62], water: [0.5, 0.5, 0.4] },
  { id: 'plant', ja: '水草用', color: [1.0, 0.9, 0.92], water: [0.4, 0.6, 0.5] },
  { id: 'marine', ja: '海水用の青', color: [0.6, 0.78, 1.0], water: [0.12, 0.34, 0.7] },
  { id: 'moon', ja: '月明かり', color: [0.35, 0.5, 0.9], water: [0.04, 0.1, 0.28] },
];

/**
 * 水槽の種類（メニューバーの「水槽選択」）。1 件 ＝ 大きさ・砂・壁紙・置く物・生物の組。
 * 選ぶと、いまの水槽を設定の saved へ控え、選んだ水槽（控えがあれば控え、無ければこの表の値）へ切り替える（main.js）
 */
export const PRESETS = [
  { id: 'reef', ja: '大水槽', size: 'big', sand: 'coral_sand', backdrop: 'rocks', items: BIG_LAYOUT,
    fish: { maiwashi: { n: 30, scale: 0.8 }, aji: { n: 12, scale: 0.35 }, madai: { n: 2, scale: 0.4 }, kasago: { n: 1, scale: 0.8 }, kakurekumanomi: { n: 4, scale: 1 }, nanyouhagi: { n: 2, scale: 1 },
      coelacanth: { n: 2, scale: 1 }, anomalocaris: { n: 1, scale: 0.9 }, amplectobelua: { n: 1, scale: 0.8 }, opabinia: { n: 2, scale: 1.2 }, nautilus: { n: 3, scale: 1 }, ammonite: { n: 5, scale: 1 }, trilobite: { n: 10, scale: 1 }, hallucigenia: { n: 5, scale: 1 } } },
  // 太古の森: Biotope3 の環境「恐竜の森」（陸の水槽）。構成は Biotope3 と同じ（トリケラトプス 3 → 5 に増やした: 被食者レフュージ 2 匹より多く保つ）
  { id: 'ancient', ja: '太古の森', size: 'dino', sand: 'coral_sand', backdrop: 'none', items: [],
    // 捕食者は代謝を下げる（獲物のトリケラトプスが 6 頭までのため。既定の 0.5 では、獲物がレフュージの 2 頭まで減り、ティラノサウルスが餓死した）
    fish: { triceratops: { n: 6, scale: 1 }, brachiosaurus: { n: 2, scale: 1 }, compsognathus: { n: 2, scale: 1, metabolic: 0.3 }, tyrannosaurus: { n: 1, scale: 1, metabolic: 0.25, preyGain: 60 } } },
  // 恐竜の谷: 環境も恐竜も自作の陸の水槽（公開版に入る）。構成と捕食者の代謝は、太古の森と同じ
  { id: 'valley', ja: '恐竜の谷', size: 'valley', sand: 'coral_sand', backdrop: 'none', items: [],
    fish: { tricera: { n: 6, scale: 1 }, brachio: { n: 2, scale: 1 }, compy: { n: 2, scale: 1, metabolic: 0.3 }, rex: { n: 1, scale: 1, metabolic: 0.25, preyGain: 60 } } },
  { id: 'standard', ja: '標準の水槽', size: '120', sand: 'coral_sand', backdrop: 'rocks', fish: { aji: { n: 12, scale: 0.35 }, madai: { n: 2, scale: 0.4 }, kasago: { n: 1, scale: 0.8 } },
    items: [{ id: 'r0', x: -0.25, z: -0.06, yaw: 0.3, s: 0.7 }, { id: 'r2', x: 0.3, z: 0.02, yaw: 1.1, s: 1 }, { id: 'vallis', x: 0.42, z: -0.12, yaw: 0, s: 0.6 }] },
].filter((p) => !BUILD.hidePresets.includes(p.id));
for (const p of PRESETS) for (const id of BUILD.exclude) delete p.fish[id];

/** 種 k を、水槽 tank（TANKS の行）に置けるか: 陸の水槽には陸の種だけ（land を持つ種は、その環境だけ）、水の水槽には水の種だけ */
export const fits = (k, tank) => (k.habitat === 'land') === !!tank?.land && (!k.land || k.land === tank.land);
