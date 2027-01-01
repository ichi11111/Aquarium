// 入口。描画・カメラ・編集の操作・VR の入口をつなぐ。
// 世界の座標: 原点は床の上の自分の位置（VR の local-floor）。水槽は前方の暗い空間に置く（置き場所は water.js の PLACE）。
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Tank, TIME } from './tank.js';
import { Post } from './post.js';
import { School, fishInfo } from './school.js';
import { loadState, saveState, sanitize, part } from './state.js';
import { buildUI } from './ui.js';
import { PRESETS } from './catalog.js';

const stage = document.getElementById('stage');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping; // 明るい所をなだらかに丸める（照明は 1 を超える光の量で当てる）
renderer.toneMappingExposure = 0.9;
renderer.shadowMap.enabled = true; // 照明の影（魚・石・水草 → 砂）
renderer.shadowMap.type = THREE.VSMShadowMap; // ふちのやわらかい影
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
stage.append(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color().setRGB(0.002, 0.003, 0.016); // 暗い部屋（ほぼ黒の紺）
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.12;

const camera = new THREE.PerspectiveCamera(36, 1, 0.02, 40);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.62;

const tank = new Tank(renderer);
scene.add(tank.group);
scene.fog = tank.fog;
const school = new School(tank);
const post = new Post(renderer);

const app = {
  state: loadState(),
  selected: -1,
  undo: null, // 直前のドラッグの前の位置 { index, x, z }
  deselect: () => {
    app.selected = -1;
    app.undo = null;
    tank.select(-1);
  },
  count: (id) => school.count(id),
  // いまの水槽の種類を、PRESETS の最初の構成へ戻す（ほかの種類の控えは変えない）
  resetScene: () => {
    const p = PRESETS.find((x) => x.id === app.state.scene);
    Object.assign(app.state, structuredClone(part(p, p)));
    app.deselect();
    queue(applyAll);
    ui.render();
  },
  onChange: (kind, id) => queue(() => applyChange(kind, id)),
  setState: (s) => {
    app.state = sanitize(s);
    app.selected = -1;
    queue(() => applyAll());
  },
};

// 変更は 1 つずつ順に反映する（読み込みの途中で次の変更が来ても、順番が入れ替わらない）
let chain = Promise.resolve();
const queue = (fn) => (chain = chain.then(fn).catch((e) => console.error(e)));

async function applyAll() {
  await tank.apply(app.state);
  scene.fog = tank.land ? null : tank.fog; // 陸の水槽には、水の減衰を掛けない
  await tank.setItems(app.state.items);
  school.pace = app.state.pace;
  await school.restore(app.state.fish, app.state.eco === 'on');
  school.refit();
  tank.select(app.selected);
  resetView();
  saveState(app.state);
}

async function applyChange(kind, id) {
  const size = tank.dims.id;
  if (kind === 'tank') {
    await tank.apply(app.state);
    if (tank.dims.id !== size) {
      school.refit();
      resetView();
    }
  } else if (kind === 'pace') {
    school.pace = app.state.pace;
  } else if (kind === 'fish') {
    await school.setPopulation(app.state.fish, app.state.eco === 'on', id); // id: 数を画面で変えた種（その数ちょうどにする）
  } else if (kind === 'restore') {
    await school.restore(app.state.fish, app.state.eco === 'on');
  } else if (kind === 'items') {
    await tank.setItems(app.state.items);
    school.refit();
    tank.select(app.selected);
  } else if (kind === 'item') {
    tank.clampItem(app.state.items[app.selected]);
    tank.moveItem(app.selected, app.state.items[app.selected]);
  }
  saveState(app.state);
}

/** 水槽の全体が入る位置へカメラを戻す */
function resetView() {
  const { w, h } = tank.dims;
  const c = tank.group.position;
  const fovH = 2 * Math.atan(Math.tan((camera.fov * Math.PI) / 360) * camera.aspect);
  const side = tank.land ? 0.56 : 0.53; // 陸の水槽は、黒枠が外へ張り出す
  const dist = Math.max((w * side) / Math.tan(fovH / 2), (h * 0.6) / Math.tan((camera.fov * Math.PI) / 360)) + tank.dims.d / 2;
  controls.target.set(c.x, c.y + h * 0.42, c.z);
  camera.position.set(c.x, c.y + h * 0.58, c.z + dist);
  controls.minDistance = 0.15;
  controls.maxDistance = dist * 2.5;
}

function resize() {
  const w = stage.clientWidth;
  const h = stage.clientHeight;
  if (renderer.xr.isPresenting) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  // 後処理と鏡像の絵の大きさ [画素]。鏡像は画面の 3/4 の細かさ
  const px = renderer.getDrawingBufferSize(new THREE.Vector2());
  post.setSize(px.x, px.y);
  tank.setMirrorSize(Math.round(px.x * 0.75), Math.round(px.y * 0.75));
}
new ResizeObserver(resize).observe(stage);

// ---- 下のメニューバー（水槽選択・編集・全体表示・VR 表示） ----
const bar = document.getElementById('bar');
const panel = document.getElementById('panel');
const editBtn = document.getElementById('editBtn');
let editing = true;
function setEditing(on) {
  editing = on;
  editBtn.classList.toggle('on', on);
  panel.classList.toggle('hidden', !on);
  stage.style.right = on ? '344px' : '0';
  bar.style.left = on ? 'calc((100% - 344px) / 2)' : '50%'; // 水槽の表示範囲の中央
  if (!on) app.deselect();
}
editBtn.onclick = () => setEditing(!editing);
document.getElementById('viewBtn').onclick = resetView;

// 水槽選択: 水槽の種類（大水槽・太古の森ほか）の一覧を、メニューバーの上に開く。大きさは、編集パネルの「水槽」タブで選ぶ
const tankBtn = document.getElementById('tankBtn');
const tankMenu = document.getElementById('tankMenu');
const PART = ['size', 'sand', 'backdrop', 'fish', 'items'];
function openTankMenu(on) {
  tankMenu.classList.toggle('hidden', !on);
  tankBtn.classList.toggle('on', on);
  if (!on) return;
  tankMenu.replaceChildren(...PRESETS.map((p) => {
    const b = document.createElement('button');
    b.textContent = p.ja;
    b.className = p.id === app.state.scene ? 'on' : '';
    b.onclick = () => {
      openTankMenu(false);
      const st = app.state;
      if (p.id === st.scene) return;
      // いまの水槽を控え、選んだ水槽（控えがあれば控え、無ければ表の値）へ切り替える
      st.saved[st.scene] = Object.fromEntries(PART.map((k) => [k, st[k]]));
      Object.assign(st, structuredClone(st.saved[p.id] ?? part(p, p)));
      delete st.saved[p.id];
      st.scene = p.id;
      app.deselect();
      queue(applyAll);
      ui.render();
    };
    return b;
  }));
}
tankBtn.onclick = () => openTankMenu(tankMenu.classList.contains('hidden'));
// 一覧の外を押したら閉じる
addEventListener('pointerdown', (e) => {
  if (!tankMenu.contains(e.target) && e.target !== tankBtn) openTankMenu(false);
});

// ---- 置いた物のドラッグ ----
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const hitPoint = new THREE.Vector3();
let drag = null;
let downAt = null;
const DRAG_START = 4; // ドラッグとみなす移動量 [px]

function setRay(e) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
}

/** ポインタの先が砂の面と交わる点を、水槽の座標で返す */
function sandPoint(e) {
  setRay(e);
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -tank.group.position.y);
  if (!ray.ray.intersectPlane(plane, hitPoint)) return null;
  return tank.group.worldToLocal(hitPoint.clone());
}

// 誤操作を防ぐ規則: 動かせるのは、「オブジェクト」タブで、クリックして選んである物だけ。
// それ以外のドラッグは、置いた物の上から始めても視点の回転になる
const movable = () => editing && ui.tab() === 'layout';
let pick = -1; // 押した位置にある物（離したときに動いていなければ選ぶ）

function itemAt(e) {
  setRay(e);
  const hit = ray.intersectObjects(tank.itemObjects, true)[0];
  if (!hit) return -1;
  let o = hit.object;
  while (o && o.userData.index === undefined) o = o.parent;
  return o ? o.userData.index : -1;
}

renderer.domElement.addEventListener('pointerdown', (e) => {
  downAt = [e.clientX, e.clientY];
  pick = -1;
  if (!movable()) return;
  pick = itemAt(e);
  if (pick < 0 || pick !== app.selected) return; // 選んでいない物の上: 視点の回転
  const it = app.state.items[pick];
  const p = sandPoint(e);
  if (!p) return;
  drag = { dx: it.x - p.x, dz: it.z - p.z, from: { x: it.x, z: it.z }, moved: false };
  controls.enabled = false;
  renderer.domElement.setPointerCapture(e.pointerId);
});

renderer.domElement.addEventListener('pointermove', (e) => {
  if (!drag) return;
  // 4px 動くまでは、クリックとして扱う（選ぶだけの操作で位置がずれない）
  if (!drag.moved && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) < DRAG_START) return;
  const p = sandPoint(e);
  if (!p) return;
  const it = app.state.items[app.selected];
  it.x = p.x + drag.dx;
  it.z = p.z + drag.dz;
  tank.clampItem(it);
  drag.moved = true;
  tank.moveItem(app.selected, it);
});

renderer.domElement.addEventListener('pointerup', (e) => {
  const still = downAt && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) < DRAG_START;
  if (drag) {
    if (drag.moved) {
      app.undo = { index: app.selected, ...drag.from }; // 「移動を取り消す」で戻す位置
      app.onChange('items');
      ui.render();
    }
    drag = null;
    controls.enabled = true;
  } else if (movable() && still && pick !== app.selected) {
    // クリック: 物の上なら選び、何も無い所なら選択を外す
    app.selected = pick;
    app.undo = null;
    tank.select(pick);
    ui.render();
  }
});

// ---- VR ----
// 没入の間は編集パネルが見えないので、鑑賞だけにする。後処理と鏡像は使わず、場面を直接描く
// ボタンは、没入（immersive-vr）に対応した環境でだけ押せる（HTTPS か localhost の、WebXR のあるブラウザ）
const vrBtn = document.getElementById('vrBtn');
vrBtn.title = 'この環境では VR 表示を使えない（WebXR と HTTPS が必要）';
navigator.xr?.isSessionSupported('immersive-vr').then((ok) => {
  vrBtn.disabled = !ok;
  if (ok) vrBtn.title = '';
}).catch(() => {});
vrBtn.onclick = async () => {
  const session = renderer.xr.getSession();
  if (session) return session.end();
  try {
    renderer.xr.setSession(await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor', 'layers'] }));
  } catch (e) {
    console.error(e);
  }
};
renderer.xr.addEventListener('sessionstart', () => {
  vrBtn.classList.add('on');
  tank.mirrorsOff();
});
renderer.xr.addEventListener('sessionend', () => {
  vrBtn.classList.remove('on');
  resize();
  resetView();
});

// ---- 毎フレーム ----
const ui = buildUI(app);
const status = document.getElementById('status');
let last = performance.now();
let fpsT = 0;
let fpsN = 0;
let fps = 0; // 確認用（window.__aq.fps()）

// 生態系の出来事（捕食・餓死・誕生）を、左上に 6 秒出す
const EVENT_TEXT = {
  eaten: (e) => `${fishInfo(e.by.id).ja}が${fishInfo(e.kind.id).ja}を捕食`,
  starved: (e) => `${fishInfo(e.kind.id).ja}が餓死`,
  born: (e) => `${fishInfo(e.kind.id).ja}が誕生`,
};
let eventText = '';
let eventT = 0;
school.onEvent = (e) => {
  eventText = EVENT_TEXT[e.type](e);
  eventT = 6;
};

renderer.setAnimationLoop(() => {
  const now = performance.now();
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  TIME.value += dt;
  school.update(dt);
  if (!renderer.xr.isPresenting) controls.update();
  if (renderer.xr.isPresenting) {
    renderer.render(scene, camera);
  } else {
    tank.updateMirrors(renderer, scene, camera);
    post.render(scene, camera, TIME.value);
  }
  fpsT += dt;
  fpsN++;
  if (fpsT > 0.5) {
    eventT -= fpsT;
    fps = Math.round(fpsN / fpsT);
    status.textContent = `${school.agents.length} 匹${eventT > 0 ? ' ・ ' + eventText : ''}`;
    ui.tick();
    fpsT = fpsN = 0;
  }
});

// 確認用（コンソールから状態を見る）
window.__aq = { app, tank, school, camera, controls, renderer, scene, post, fps: () => fps };

setEditing(true);
resize();
queue(applyAll).then(() => document.getElementById('loading').classList.add('done'));
