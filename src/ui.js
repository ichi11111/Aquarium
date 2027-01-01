// 編集パネル（水槽・生物・オブジェクト）。設定を書き換えて、変えた種類を onChange で知らせる。水槽の種類は、メニューバーの「水槽選択」（main.js）
import { TANKS, FISH_KINDS, fits, HABITATS, ITEMS, SANDS, BACKDROPS, LIGHTS, ON_OFF, DUSTS, MAX_FISH, MAX_ITEMS } from './catalog.js';
import { totalFish } from './state.js';
import { School, fishInfo } from './school.js';
import { ENERGY, TUNE, tuneFor } from './behaviors.js';

/** 種の食性の説明。肉食は獲物の種を並べる */
const dietText = (k) =>
  k.prey ? `肉食（獲物: ${k.prey.map((id) => fishInfo(id)?.ja ?? id).join('・')}）` : '捕食しない';

/** 要素を作る小さな関数。h('div', { class: 'row' }, 子…) */
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (v !== false && v != null) e[k] = v;
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c);
  return e;
}

const TABS = [
  { id: 'tank', ja: '水槽' },
  { id: 'fish', ja: '生物' },
  { id: 'layout', ja: 'オブジェクト' },
];

/**
 * @param app { state, selected, onChange(kind), count(id) }
 *   kind: 'tank' 水槽の設定 / 'pace' 泳ぐ速さ / 'fish' 魚と生態系 / 'restore' 個体数を設定の数へ戻す / 'items' 置く物の増減 / 'item' 選んだ物の移動・向き・大きさ
 *   count(id): 種のいまの個体数
 */
export function buildUI(app) {
  const tabs = document.getElementById('tabs');
  const body = document.getElementById('body');
  let tab = 'tank';
  let live = {}; // 生物のタブの数の表示（種の id → 要素）。いまの個体数を出す
  const open = new Set(); // 生物のタブで、詳細を開いている種の id

  const select = (label, list, key, kind = 'tank', after = null) =>
    h('div', { class: 'row' }, h('label', { textContent: label }),
      h('select', { onchange: (e) => { app.state[key] = e.target.value; app.onChange(kind); after?.(); } },
        list.map((x) => h('option', { value: x.id, textContent: x.ja, selected: app.state[key] === x.id }))));

  const slider = (label, value, min, max, step, show, oninput, onchange) => {
    const val = h('span', { class: 'val', textContent: show(value) });
    return h('div', { class: 'row' }, h('label', { textContent: label }),
      h('input', { type: 'range', min, max, step, value,
        oninput: (e) => { val.textContent = show(+e.target.value); oninput?.(+e.target.value); },
        onchange: (e) => onchange?.(+e.target.value) }), val);
  };

  const isLand = () => !!TANKS.find((t) => t.id === app.state.size)?.land; // 陸の水槽（恐竜の森）
  const views = {
    tank: () => isLand() ? [
      h('div', { class: 'row' }, h('button', { class: 'btn', textContent: '初期設定に戻す', title: 'この水槽を、最初の構成（生物）へ戻す',
        onclick: () => { if (confirm('この水槽を初期設定に戻しますか？（生物）')) app.resetScene(); } })),
      h('h3', { textContent: '照明' }),
      select('光の色', LIGHTS, 'light'),
      slider('明るさ', app.state.bright, 0.4, 1.6, 0.05, (v) => v.toFixed(2), (v) => { app.state.bright = v; app.onChange('tank'); }),
      select('影', ON_OFF, 'shadow'),
    ] : [
      h('div', { class: 'row' }, h('button', { class: 'btn', textContent: '初期設定に戻す', title: 'いまの水槽の種類を、最初の構成（サイズ・砂・壁紙・置く物・生物）へ戻す',
        onclick: () => { if (confirm('この水槽を初期設定に戻しますか？（サイズ・砂・壁紙・置く物・生物）')) app.resetScene(); } })),
      h('h3', { textContent: '水槽' }),
      select('サイズ', TANKS.filter((t) => !t.land), 'size', 'tank', render), // render: 生物のタブの「この水槽には大きい」の注意書きを更新する
      select('砂', SANDS, 'sand'),
      select('壁紙', BACKDROPS, 'backdrop'),
      h('h3', { textContent: '照明と水' }),
      select('光の色', LIGHTS, 'light'),
      slider('明るさ', app.state.bright, 0.4, 1.6, 0.05, (v) => v.toFixed(2), (v) => { app.state.bright = v; app.onChange('tank'); }),
      slider('濁り', app.state.murk, 0, 1, 0.05, (v) => v.toFixed(2), (v) => { app.state.murk = v; app.onChange('tank'); }),
      select('光の筋', ON_OFF, 'shafts'),
      select('影', ON_OFF, 'shadow'),
      select('水中の粒', DUSTS, 'dust'),
    ],

    fish: () => {
      const eco = app.state.eco === 'on';
      live = {};
      const out = [
        slider('泳ぐ速さ', app.state.pace, 0.5, 1.5, 0.05, (v) => `× ${v.toFixed(2)}`, (v) => { app.state.pace = v; app.onChange('pace'); }),
        h('h3', { textContent: '生態系' }),
        select('生態系', ON_OFF, 'eco', 'fish', () => render()),
        h('p', { class: 'note', textContent: eco
          ? '肉食は獲物を狩り、獲物は逃げる。食べられなければ餓死し、満ちると繁殖する。数は、いまの個体数（捕食と繁殖で変わる。増えるのは、＋／− で決めた数まで）。'
          : '生物は増減しない。捕食・逃避・休息も行わない。' }),
        h('p', { class: 'note', textContent: `合計の上限 ${MAX_FISH} 匹` }),
      ];
      const depthCm = Math.round(TANKS.find((t) => t.id === app.state.size).d * 100);
      let group = '';
      for (const k of FISH_KINDS) {
        if (!fits(k, TANKS.find((t) => t.id === app.state.size))) continue; // 陸の水槽には陸の種だけ、水の水槽には水の種だけ
        if (k.group !== group) out.push(h('h3', { textContent: (group = k.group) }));
        const info = fishInfo(k.id);
        const f = app.state.fish[k.id];
        const n = f?.n ?? 0; // 設定の数（生態系ありの間は上限）
        // 表示する数は、いまの個体数。＋／− は、いまの数から 1 匹ずつ増減する（設定の数も、その数にする）
        const set = (d) => {
          const now = n > 0 ? app.count(k.id) : 0;
          const m = Math.max(0, Math.min(k.max, now + d, n + MAX_FISH - totalFish(app.state)));
          if (m === now && m === n) return;
          if (m === 0) delete app.state.fish[k.id];
          else app.state.fish[k.id] = { ...f, n: m, scale: f?.scale ?? k.scale ?? 1 }; // 種ごとの値（速さほか）は残す
          app.onChange('fish', k.id);
          render();
        };
        const isOpen = open.has(k.id);
        const toggle = h('button', { class: 'more', textContent: isOpen ? '−' : '＋', title: '詳細（大きさ・速さ・生態系の値）', onclick: () => { isOpen ? open.delete(k.id) : open.add(k.id); render(); } });
        // 折りたたんだ行: 名前・いまの個体数・数の増減。注意書き（獲物がいない・水槽に対して大きい）は常に出す
        const block = [
          h('div', { class: 'row' }, toggle,
            h('span', { class: 'name' }, info?.ja ?? k.id, h('small', { textContent: `${Math.round((info?.typicalCm ?? 0) * (f?.scale ?? k.scale ?? 1))}cm` }),
),
            h('div', { class: 'step' },
              h('button', { textContent: '−', onclick: (e) => set(e.shiftKey ? -10 : -1) }),
              (live[k.id] = h('span', { textContent: n > 0 ? app.count(k.id) : 0 })),
              h('button', { textContent: '＋', onclick: (e) => set(e.shiftKey ? 10 : 1) }))),
          // 肉食で、捕食できる獲物（自身の体長の 0.8 倍以下・3 匹以上）がいないと、餓死する
          eco && n > 0 && k.prey && !School.hasPrey(k, app.state.fish) && h('p', { class: 'note danger', textContent: `捕食できる獲物がいない（体長 ${Math.floor(info.typicalCm * f.scale * ENERGY.preyRatio)}cm 以下・${ENERGY.refuge + 1} 匹以上が要る）。餓死する。` }),
          // 体長が水槽の奥行きの 6 割を超えると、向きを変える余地が足りない
          n > 0 && info.typicalCm * f.scale > depthCm * 0.6 && h('p', { class: 'note danger', textContent: `この水槽（奥行き ${depthCm}cm）には大きい。${Math.floor((depthCm * 0.6) / 5) * 5}cm 以下が目安。` }),
        ];
        // 詳細: 食性・大きさ・種ごとの値（速さ・代謝ほか。behaviors.js の TUNE）
        if (isOpen) {
          const detail = [h('p', { class: 'note diet', textContent: `${HABITATS[k.habitat].ja} ・ ${dietText(k)}` })];
          if (n > 0) {
            detail.push(slider('大きさ', f.scale, 0.3, 3, 0.05, (v) => `${Math.round(info.typicalCm * v)}cm`, null,
              (v) => { f.scale = v; app.onChange('fish'); render(); }));
            for (const t of tuneFor(k)) {
              const digits = t.step < 1 ? 2 : 0;
              const row = slider(t.ja, f[t.key] ?? t.def, t.min, t.max, t.step, (v) => (t.unit === '×' ? `× ${v.toFixed(2)}` : v.toFixed(digits)),
                (v) => {
                  // 既定と同じ値は持たない（設定と共有リンクを短く保つ）
                  if (Math.abs(v - t.def) < 1e-6) delete f[t.key];
                  else f[t.key] = v;
                  app.onChange('fish');
                });
              row.title = `${t.note}${t.unit && t.unit !== '×' ? `（${t.unit}）` : ''}。既定 ${t.def}`;
              detail.push(row);
            }
            detail.push(h('div', { class: 'row' }, h('button', { class: 'btn', textContent: '既定の値に戻す', onclick: () => {
              for (const t of TUNE) delete f[t.key];
              f.scale = k.scale ?? 1; // 大きさも、追加したときの値へ戻す
              app.onChange('fish');
              render();
            } })));
          } else {
            detail.push(h('p', { class: 'note', textContent: '数を 1 以上にすると、大きさ・速さ・生態系の値を変えられる。' }));
          }
          block.push(h('div', { class: 'detail' }, detail));
        }
        out.push(h('div', { class: 'fish' }, block));
      }
      out.push(h('p', { class: 'note', textContent: '左の ＋ で詳細（大きさ・速さ・生態系の値）。Shift を押しながら数の ＋／− で 10 匹ずつ。' }));
      return out;
    },

    layout: () => {
      if (isLand()) return [h('p', { class: 'note', textContent: 'この水槽（恐竜の森）の木・岩・シダ・池は、環境のモデルに含まれる。置く物の追加はできない。' })];
      const out = [h('p', { class: 'note', textContent: `置いた物 ${app.state.items.length} 個（上限 ${MAX_ITEMS} 個）。クリックで選び、選んだ物だけドラッグで動く。` })];
      const it = app.state.items[app.selected];
      if (it) {
        const meta = ITEMS.find((x) => x.id === it.id);
        out.push(h('div', { class: 'sel' },
          h('div', { class: 'row' }, h('strong', { textContent: meta.ja })),
          slider('向き', Math.round((it.yaw * 180) / Math.PI), -180, 180, 5, (v) => `${v}°`, (v) => { it.yaw = (v * Math.PI) / 180; app.onChange('item'); }, () => app.onChange('items')),
          slider('大きさ', it.s, 0.3, 5, 0.05, (v) => `×${v.toFixed(2)}`, (v) => { it.s = v; app.onChange('item'); }, () => app.onChange('items')),
          h('div', { class: 'row' },
            app.undo?.index === app.selected && h('button', { class: 'btn', textContent: '移動を取り消す', onclick: () => {
              it.x = app.undo.x;
              it.z = app.undo.z;
              app.undo = null;
              app.onChange('items');
              render();
            } }),
            h('button', { class: 'btn danger', textContent: '削除', onclick: () => {
              app.state.items.splice(app.selected, 1);
              app.selected = -1;
              app.undo = null;
              app.onChange('items');
              render();
            } }))));
      }
      let group = '';
      let grid = null;
      for (const m of ITEMS) {
        if (m.group !== group) {
          out.push(h('h3', { textContent: (group = m.group) }));
          out.push((grid = h('div', { class: 'grid' })));
        }
        grid.append(h('button', { textContent: m.ja, onclick: () => {
          if (app.state.items.length >= MAX_ITEMS) return;
          app.state.items.push({ id: m.id, x: (Math.random() - 0.5) * 0.3, z: (Math.random() - 0.5) * 0.1, yaw: Math.random() * 6.28 - 3.14, s: 1 });
          app.selected = app.state.items.length - 1;
          app.onChange('items');
          render();
        } }));
      }
      return out;
    },
  };

  function render() {
    tabs.replaceChildren(...TABS.map((t) => h('button', { textContent: t.ja, class: t.id === tab ? 'on' : '', onclick: () => { tab = t.id; if (tab !== 'layout') app.deselect(); render(); } })));
    body.replaceChildren(...views[tab]());
  }
  render();
  /** いまの個体数の表示を更新する（描画ループから 0.5 秒ごと） */
  const tick = () => {
    if (tab !== 'fish') return;
    for (const [id, el] of Object.entries(live)) el.textContent = app.state.fish[id] ? app.count(id) : 0;
  };
  return { render, tick, tab: () => tab, show: (id) => { tab = id; render(); } };
}
