// 生態系の行動部品とエネルギー収支の定数（Biotope3 の Ecosystem/Behaviors・Energy の移植。CLAUDE.md 5-3〜5-5）。
//
// 行動部品は、個体 me と世界 world を見て目標設定（Intent）を返すだけで、位置・向き・エネルギーは書き換えない。
// 書き換えてよいのは個体の記憶（me.goal・me.mem）だけ。成立しない状況では null を返し、次の優先度へ判定を譲る。
// 捕食は Intent.eat で申告し、収支は School が処理する。継続時間と冷却時間も申告するだけで、時刻の管理は School が行う。
//
// world（School）から使うもの:
//   time 時刻 [s] / nearestPrey(me, range) / nearestPredator(me, radius, chased) / mouthDistance(me, prey)
//   arrived(me) 目的地に着いたか / newGoal(me) 生息層から目的地を選び直す / groupGoal(me) 群れで共有する目的地

/** エネルギー収支（Wolf Sheep Predation 型）。値は Biotope3 と同じ */
export const ENERGY = {
  start: [30, 70], // 初期値の範囲（個体ごとに抽選。繁殖と餓死がそろわないように）
  max: 100,
  metabolic: 0.5, // 代謝 [/s]
  income: 2.0, // 捕食しない種の獲得 [/s]（常に一定。場所と状態によらない）
  preyGain: 30, // 捕食 1 回の獲得
  hungry: 70, // 空腹の閾値。これを下回ると捕食を始める
  reproduce: 90, // 繁殖の閾値
  cost: 40, // 繁殖 1 回の消費
  bite: 100, // 噛みつき 1 回で獲物から減らす量
  refuge: 2, // 被食者レフュージ。個体数がこの値以下の種は捕食されない
  preyRatio: 0.8, // 捕食できる獲物の体長の上限（自身の体長に対する割合）
};

/**
 * 種ごとに変えられる値（編集パネルの生物タブの詳細）。設定の fish[id] に、既定と違う値だけを持つ。
 * key: 名前　ja: 表示名　who: 対象（all 全種 / hunter 肉食 / grazer 捕食しない種）　def: 既定（speed 以外は ENERGY の値）
 */
export const TUNE = [
  { key: 'speed', ja: '速さ', who: 'all', min: 0.5, max: 2, step: 0.05, def: 1, unit: '×', note: '巡航速度の倍率' },
  { key: 'metabolic', ja: '代謝', who: 'all', min: 0.1, max: 2, step: 0.05, def: ENERGY.metabolic, unit: '/秒', note: 'エネルギーの消費' },
  { key: 'income', ja: '獲得', who: 'grazer', min: 0, max: 5, step: 0.1, def: ENERGY.income, unit: '/秒', note: 'エネルギーの獲得（捕食しない種）' },
  { key: 'preyGain', ja: '捕食の獲得', who: 'hunter', min: 10, max: 100, step: 5, def: ENERGY.preyGain, unit: '', note: '捕食 1 回で得るエネルギー' },
  { key: 'hungry', ja: '空腹の閾値', who: 'hunter', min: 20, max: 100, step: 5, def: ENERGY.hungry, unit: '', note: 'エネルギーがこれを下回ると狩る' },
  { key: 'reproduce', ja: '繁殖の閾値', who: 'all', min: 50, max: 100, step: 5, def: ENERGY.reproduce, unit: '', note: 'エネルギーがこれ以上で 1 匹生む' },
];
/** 種 kind に当てはまる値の一覧 */
export const tuneFor = (kind) => TUNE.filter((p) => p.who === 'all' || (p.who === 'hunter') === !!kind.prey);

const rand = (a, b) => a + Math.random() * (b - a);

/**
 * 目標設定。
 * state: 状態の名前　target: 目標点　f: 速度倍率（巡航速度に対する。0 は停止）　motion: 魚キットの動き
 * paced: 平常の状態（速度倍率と動きを、泳ぎ方の型のペースで決める。群れの整列・結合と生息層の拘束も作用する）
 * prey: 追っている獲物（回避の対象から外す）　eat: 噛みつく獲物
 * duration: 継続時間 [s]（この間は上位の行動部品だけが割り込める）　cooldown: 継続の後、この行動部品を選ばない時間 [s]
 */
const intent = (state, target, more) => ({ state, target, f: 1, motion: 'swim', paced: false, prey: null, eat: null, duration: 0, cooldown: 0, ...more });

/**
 * 捕食（Seek）。空腹のとき、索敵半径内の最近傍の獲物へ向かい、口が届いている間は一定の間隔で噛みつく。
 * range: 索敵半径 [自身の体長]　speed: 追跡の速度倍率（逃避より大きくする）
 * contact: 口が届いたとみなす距離 [獲物の体長]（口から獲物の中心まで）　biteEvery: 噛みつきの間隔 [s]
 * reach: 口が届く距離に足す長さ [自身の体長]（吸い込み・付属肢で、口の先の獲物を捕る種）
 */
export const Hunt = ({ range = 4, speed = 1.7, contact = 0.5, reach = 0, biteEvery = 1.5 } = {}) => ({
  name: 'hunt',
  eco: true,
  decide(me, world) {
    if (me.energy >= me.tune.hungry) return null;
    const prey = world.nearestPrey(me, range * me.len);
    if (!prey) return null;
    let eat = null;
    if (world.mouthDistance(me, prey) < contact * prey.len + reach * me.len && world.time >= me.mem.nextBite) {
      me.mem.nextBite = world.time + biteEvery;
      eat = prey;
    }
    return intent('hunt', world.aim(me, prey), { f: speed, motion: 'power', prey, eat });
  },
});

/**
 * 逃避（Flee）。逃避半径内の最近傍の天敵と反対の向きへ進む。
 * radius: 逃げ始める距離 [天敵の体長]　speed: 逃避の速度倍率　ahead: 目標点までの距離 [自身の体長]
 * chased: true なら、捕食の状態にある天敵だけから逃げる（false は Biotope3 と同じで、天敵が満腹でも逃げる）
 */
export const Flee = ({ radius = 1.2, speed = 1.3, ahead = 3, chased = true } = {}) => ({
  name: 'flee',
  eco: true,
  decide(me, world) {
    const enemy = world.nearestPredator(me, radius, chased);
    if (!enemy) return null;
    const aim = me.mem.aim.subVectors(me.pos, enemy.pos);
    const dist = aim.length();
    if (dist < 1e-4) return null;
    aim.multiplyScalar((ahead * me.len) / dist).add(me.pos);
    return intent('flee', aim, { f: speed, motion: 'power' });
  },
});

/** 群れ（Boids）。群れで共有する目的地へ向かう。分離・整列・結合の重みは泳ぎ方の型（STYLES）が持つ */
export const Flock = () => ({
  name: 'flock',
  decide(me, world) {
    return intent('flock', world.groupGoal(me), { paced: true });
  },
});

/**
 * 休息。満腹のとき、その場で止まる。
 * above: 休み始めるエネルギー　duration: 休む時間 [s]　cooldown: 休んだ後に休まない時間 [s]
 */
export const Rest = ({ above = 80, duration = [6, 10], cooldown = 10 } = {}) => ({
  name: 'rest',
  eco: true,
  decide(me) {
    if (me.energy < above) return null;
    return intent('rest', me.mem.aim.copy(me.pos), { f: 0, motion: 'hover', duration: rand(...duration), cooldown });
  },
});

/** 徘徊。生息層の中の無作為な目的地へ向かい、着いたら選び直す。常に成立する（行動則の末尾に置く） */
export const Wander = () => ({
  name: 'wander',
  decide(me, world) {
    if (world.arrived(me)) world.newGoal(me);
    return intent('wander', me.goal, { paced: true });
  },
});
