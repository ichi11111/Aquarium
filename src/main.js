// 入口。描画・カメラ・編集の操作・VR の入口をつなぐ。
// 世界の座標: PC では、原点の前方の暗い空間に水槽を置く（置き場所は water.js の PLACE）。VR では、見る人の側を動かして置き方を決める（下の「VR の置き方」）。
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Tank, TIME, PLACE } from './tank.js';
import { School, fishInfo } from './school.js';
import { loadState, saveState, sanitize, part } from './state.js';
import { buildUI } from './ui.js';
import { PRESETS } from './catalog.js';

const stage = document.getElementById('stage');

// ---- 確認用の記録（手元のサーバで開いたときだけ）----
// 進み具合（起動・読み込みの完了・VR の開始とフレーム数・エラー・描画の中断）を、サーバのアクセス記録へ残す。
// Vision Pro でページが落ちた場所を、Mac の側から調べるために使う。LAN のアドレスで開いたときか、URL に ?log を付けたときだけ送る（公開版では送らない）
const QUERY = new URLSearchParams(location.search);
const DEV = /^(192\.168\.|10\.)/.test(location.hostname) || QUERY.has('log');
const T0 = performance.now();
function trace(step, data = {}) {
  if (!DEV) return;
  try {
    navigator.sendBeacon('/__log?' + new URLSearchParams({ step, t: ((performance.now() - T0) / 1000).toFixed(1), ...data }));
  } catch { /* 記録は、失敗しても何もしない */ }
}
addEventListener('error', (e) => trace('error', { msg: String(e.message).slice(0, 160), at: `${String(e.filename).split('/').pop()}:${e.lineno}` }));
addEventListener('unhandledrejection', (e) => trace('error', { msg: String(e.reason?.message ?? e.reason).slice(0, 160) }));
addEventListener('pagehide', () => trace('pagehide'));

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
let leaving = false;
/** GPU のメモリを返してから、ページを読み込み直す（設定は保存済み。新しいページは、保存した水槽から始まる） */
function restart() {
  if (leaving) return;
  leaving = true;
  renderer.setAnimationLoop(null);
  const note = document.createElement('div');
  note.textContent = '読み込み中…';
  note.style.cssText = 'position:fixed;inset:0;display:grid;place-items:center;background:#01010a;color:#9fb0c8;font-size:15px;z-index:99';
  document.body.append(note);
  try { renderer.dispose(); renderer.forceContextLoss(); } catch {}
  setTimeout(() => location.reload(), 700);
}
// 描画が止まったら（メモリ不足）、ページを読み込み直す。画像のメモリを返したテクスチャは送り直せず、戻っても白や黒で描かれるため。
// 続けて止まる場合に繰り返さないよう、2 分間に 3 回まで
renderer.domElement.addEventListener('webglcontextlost', () => {
  if (leaving) return;
  trace('contextlost');
  const now = Date.now();
  const times = JSON.parse(sessionStorage.getItem('aquatank.lost') ?? '[]').filter((t) => now - t < 120000);
  if (times.length >= 3) return;
  sessionStorage.setItem('aquatank.lost', JSON.stringify([...times, now]));
  restart();
});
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
  school.prune(app.state.fish); // 前の水槽だけにいた種のモデルを、次の水槽を読み込む前に返す
  await tank.apply(app.state);
  scene.fog = tank.land ? null : tank.fog; // 陸の水槽には、水の減衰を掛けない
  await tank.setItems(app.state.items);
  school.pace = app.state.pace;
  await school.restore(app.state.fish, app.state.eco === 'on');
  school.refit();
  school.release(); // 前の水槽の種のモデルとテクスチャを返す（Vision Pro では、持ち続けると描画が止まる）
  tank.select(app.selected);
  resetView();
  saveState(app.state);
  if (vrView) enterVR(); // VR の間に水槽を作り直したら（読み込みの途中で VR に入った場合）、置き方を決め直す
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
    renderer.xr.setSession(await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor'] }));
  } catch (e) {
    console.error(e);
  }
};
// VR の置き方: 水槽は作り直さない。見る人の側（カメラの親 rig）を S 倍にして、水槽を 1 ÷ S の大きさに見せる
// （両目の間隔も S 倍になるので、立体感も小さい水槽のものになる。水の減衰は、元の大きさの水槽のまま）。
// 値は、見かけの長さ [m]: 水槽の幅の上限・砂の基準面の高さ・自分から手前のガラスまでの距離・床の半径
const VR = { width: 2.0, sand: 0.7, front: 0.8, floor: 6 };
const VR_BACK = new THREE.Color().setRGB(0.022, 0.026, 0.036); // VR の周りの色（暗い灰色）
const VR_FLOOR = new THREE.Color().setRGB(0.05, 0.054, 0.062); // 足もとの床の色（遠くは周りの色へ溶ける）
const DARK_BACK = scene.background;
const rig = new THREE.Group();
rig.add(camera);
const room = new THREE.Group(); // 台と床（VR の間だけ）
room.visible = false;
scene.add(rig, room);
const standMat = new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 0.6, fog: false }); // 黒枠と同じ黒
const floorMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, fog: false });
let vrView = false; // VR の置き方で描いている間（没入中か、確認用の表示）

function enterVR() {
  const S = Math.max(1, tank.dims.w / VR.width);
  rig.scale.setScalar(S);
  rig.position.set(0, PLACE.y - S * VR.sand, S * VR.front - PLACE.front);
  for (const o of room.children) o.geometry.dispose();
  room.clear();
  // 台: 黒枠の下から床まで。黒枠より見かけ 1cm 外へ出す
  const box = tank.outline();
  const y0 = rig.position.y;
  const stand = new THREE.Mesh(new THREE.BoxGeometry(box.max.x - box.min.x + 0.02 * S, box.min.y - y0, box.max.z - box.min.z + 0.02 * S), standMat);
  stand.position.set((box.min.x + box.max.x) / 2, (box.min.y + y0) / 2, (box.min.z + box.max.z) / 2);
  // 床: 自分の足もとを中心にした円。中心は床の色、ふちは周りの色
  const geo = new THREE.CircleGeometry(VR.floor * S, 64);
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) (i === 0 ? VR_FLOOR : VR_BACK).toArray(col, i * 3);
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const floor = new THREE.Mesh(geo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(rig.position.x, y0, rig.position.z);
  room.add(stand, floor);
  room.visible = true;
  scene.background = VR_BACK;
  // VR で使わない描画先（後処理・鏡像）のメモリを返す。戻すのは leaveVR の resize()
  vrView = true;
}

function leaveVR() {
  rig.scale.setScalar(1);
  rig.position.set(0, 0, 0);
  room.visible = false;
  scene.background = DARK_BACK;
  vrView = false;
  resize();
  resetView();
}

/** 確認用: VR の置き方を PC の画面で見る。見る人の目は、床から eye [m]・下向きに pitch [rad]・左右へ yaw [rad] */
function vrPreview(on, eye = 1.2, pitch = -0.1, yaw = 0) {
  if (!on) return leaveVR();
  enterVR();
  camera.position.set(0, eye, 0);
  camera.rotation.set(pitch, yaw, 0, 'YXZ');
}

let vrFrames = 0;
let xrTarget = null; // VR の描画先。three.js は VR の終了で捨てないため、ここで捨てる（VR に入り直すたびに積み上がる）
renderer.xr.addEventListener('sessionstart', () => {
  vrBtn.classList.add('on');
  vrFrames = 0;
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  trace('vr-start', { buffer: `${size.x}x${size.y}` });
  enterVR();
  trace('vr-placed', { S: rig.scale.x.toFixed(2) });
});
renderer.xr.addEventListener('sessionend', () => {
  vrBtn.classList.remove('on');
  trace('vr-end', { frames: vrFrames });
  if (xrTarget?.samples > 0) {
    xrTarget.depthTexture?.dispose();
    xrTarget.dispose();
  }
  xrTarget = null;
  leaveVR();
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
  if (!vrView) controls.update();
  // 後処理は使わず、直接描く（全機器。後処理の描画先は 200MB を超え、Vision Pro で描画が止まる。2027-01-03）
  renderer.render(scene, camera);
  if (renderer.xr.isPresenting) xrTarget = renderer.getRenderTarget();
  if (renderer.xr.isPresenting && [1, 30, 300, 1800].includes(++vrFrames)) trace('vr-frame', { n: vrFrames, fps, tris: renderer.info.render.triangles, rt: `${xrTarget?.width}x${xrTarget?.height}s${xrTarget?.samples}` });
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
window.__aq = { app, tank, school, camera, controls, renderer, scene, fps: () => fps, vrPreview };

setEditing(true);
resize();
trace('boot', { dpr: devicePixelRatio, touch: navigator.maxTouchPoints, xr: navigator.xr ? 1 : 0, win: `${innerWidth}x${innerHeight}`, tex: renderer.capabilities.maxTextureSize, scene: app.state.scene });
queue(applyAll).then(() => {
  document.getElementById('loading').classList.add('done');
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  trace('loaded', { buffer: `${size.x}x${size.y}`, n: school.agents.length });
});
