// 壁紙（バックスクリーン）の画像を作る。
// 色の壁紙: キャンバスに描く。景色の壁紙: 小物キットの石・流木・水草を並べた別の場面を 1 回だけ描画して画像にする。
import * as THREE from 'three';

const css = (v, a = 1) => `rgba(${v.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255)).join(',')},${a})`;

/** 色の壁紙。上端 top → 下端 bot の濃淡に、照明の当たる中央下の明るみと、四隅の暗がりを足す */
export function gradientTexture(b) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, css(b.top));
  grad.addColorStop(1, css(b.bot));
  g.fillStyle = grad;
  g.fillRect(0, 0, 512, 256);
  const mid = b.top.map((x, i) => (x + b.bot[i]) * 0.5 + 0.04);
  const glow = g.createRadialGradient(256, 190, 0, 256, 190, 300);
  glow.addColorStop(0, css(mid, 0.55));
  glow.addColorStop(1, css(mid, 0));
  g.fillStyle = glow;
  g.fillRect(0, 0, 512, 256);
  const dark = g.createRadialGradient(256, 140, 150, 256, 140, 380);
  dark.addColorStop(0, 'rgba(0,0,0,0)');
  dark.addColorStop(1, 'rgba(0,0,0,0.5)');
  g.fillStyle = dark;
  g.fillRect(0, 0, 512, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return { texture: t, dispose: () => t.dispose() };
}

/** 再現できる乱数（mulberry32） */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 景色の作り。rows: 並べる物の帯。ids から選んだ物を n 個、x（左右）・z（奥行き。0 が手前）・s（倍率）の範囲へ散らす。
 * water: 遠くの水の色（上端・下端）。seed: 乱数の種
 */
export const SCENES = {
  plants: {
    seed: 11, water: [[0.2, 0.42, 0.3], [0.02, 0.09, 0.06]], sand: 'river_sand',
    rows: [
      { ids: ['vallis'], n: 16, x: [-2.2, 2.2], z: [1.6, 3.0], s: [1.4, 2.4] },
      { ids: ['rotala', 'ludwigia', 'hygro'], n: 26, x: [-1.9, 1.9], z: [0.9, 1.9], s: [1.6, 2.8] },
      { ids: ['sword', 'swordUp'], n: 6, x: [-1.4, 1.4], z: [0.6, 1.3], s: [1.0, 1.6] },
      { ids: ['crypt', 'fern'], n: 12, x: [-1.3, 1.3], z: [0.25, 0.8], s: [1.2, 2.0] },
      { ids: ['k2', 'k4'], n: 3, x: [-0.9, 0.9], z: [0.5, 1.0], s: [0.8, 1.3] },
      { ids: ['hair'], n: 30, x: [-1.0, 1.0], z: [0.0, 0.6], s: [1.5, 2.5] },
    ],
  },
  rocks: {
    seed: 5, water: [[0.2, 0.42, 0.55], [0.02, 0.08, 0.14]], sand: 'coral_sand',
    rows: [
      { ids: ['r0'], n: 1, x: [-0.45, -0.3], z: [0.9, 1.0], s: [2.0, 2.2] },
      { ids: ['k1', 'k3'], n: 2, x: [0.35, 0.9], z: [1.0, 1.6], s: [1.6, 2.2] },
      { ids: ['r2', 'r3', 'k5'], n: 7, x: [-1.3, 1.3], z: [0.4, 1.4], s: [0.8, 1.6] },
      { ids: ['r0', 'k2'], n: 3, x: [-2.4, 2.4], z: [2.2, 3.2], s: [2.5, 3.5] },
      { ids: ['montecarlo', 'hc'], n: 46, x: [-1.2, 1.2], z: [0.0, 1.2], s: [1.6, 3.0] },
    ],
  },
  wood: {
    seed: 23, water: [[0.34, 0.36, 0.22], [0.05, 0.06, 0.03]], sand: 'river_sand',
    rows: [
      { ids: ['w2', 'w3'], n: 4, x: [-0.9, 0.9], z: [0.7, 1.3], s: [2.6, 3.6] },
      { ids: ['w1'], n: 5, x: [-1.5, 1.5], z: [0.9, 2.0], s: [2.5, 4.0] },
      { ids: ['vallis'], n: 9, x: [-2.2, 2.2], z: [1.8, 3.0], s: [1.4, 2.2] },
      { ids: ['fern', 'anubias'], n: 16, x: [-1.2, 1.2], z: [0.3, 1.2], s: [1.5, 2.6] },
      { ids: ['moss', 'crypt'], n: 14, x: [-1.2, 1.2], z: [0.1, 0.9], s: [1.5, 2.4] },
      { ids: ['r2', 'r3'], n: 5, x: [-1.2, 1.2], z: [0.2, 0.9], s: [0.8, 1.4] },
    ],
  },
};

/**
 * 景色の壁紙を描画して画像にする。
 * @param loadGlb 小物キットの glb を読む関数（'objects/<id>.glb' → シーン）
 * @param aspect 壁紙の横 ÷ 縦
 */
export async function sceneTexture(renderer, id, aspect, loadGlb) {
  const def = SCENES[id];
  const rand = rng(def.seed);
  const range = ([a, b]) => a + (b - a) * rand();
  const scene = new THREE.Scene();
  const [top, bot] = def.water;
  const fogColor = new THREE.Color().setRGB(...top.map((x, i) => (x + bot[i]) * 0.5), THREE.SRGBColorSpace);
  scene.fog = new THREE.Fog(fogColor, 0.9, 4.2);
  // 遠くの水: 上が明るい濃淡を、いちばん奥の板に描く
  const far = gradientCanvas(top, bot);
  const sky = new THREE.Mesh(new THREE.PlaneGeometry(30, 12), new THREE.MeshBasicMaterial({ map: far, fog: false, depthWrite: false }));
  sky.position.set(0, 2.5, -9);
  sky.renderOrder = -1;
  scene.add(sky);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x60584a, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 2.4);
  sun.position.set(0.4, 3, 1.2);
  scene.add(sun);

  // 砂: キットのタイルの表の材質を、広い板へ敷く
  const sandSrc = await loadGlb(`objects/${def.sand}.glb`);
  const sandMat = sandSrc.getObjectByName('top').material;
  const ground = new THREE.PlaneGeometry(16, 10);
  ground.rotateX(-Math.PI / 2);
  const p = ground.attributes.position;
  for (let i = 0; i < p.count; i++) ground.attributes.uv.setXY(i, p.getX(i) / 0.1, p.getZ(i) / 0.1);
  const g = new THREE.Mesh(ground, sandMat);
  g.position.z = -3.5;
  scene.add(g);

  const ids = [...new Set(def.rows.flatMap((r) => r.ids))];
  const src = Object.fromEntries(await Promise.all(ids.map(async (k) => [k, await loadGlb(`objects/${k}.glb`)])));
  for (const row of def.rows) {
    for (let i = 0; i < row.n; i++) {
      const o = src[row.ids[Math.floor(rand() * row.ids.length)]].clone();
      o.position.set(range(row.x), 0, -range(row.z));
      o.rotation.y = rand() * Math.PI * 2;
      o.scale.setScalar(range(row.s));
      scene.add(o);
    }
  }

  const camera = new THREE.PerspectiveCamera(36, aspect, 0.05, 30);
  camera.position.set(0, 0.34, 1.35);
  camera.lookAt(0, 0.42, -1);
  const height = 640;
  const target = new THREE.WebGLRenderTarget(Math.round(height * aspect), height, { type: THREE.HalfFloatType, samples: 4 });
  // XR の描画先へ切り替わらないよう、描く間だけ XR を切る
  const xr = renderer.xr.enabled;
  renderer.xr.enabled = false;
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  renderer.xr.enabled = xr;
  far.dispose();
  sky.geometry.dispose();
  ground.dispose();
  return { texture: target.texture, dispose: () => target.dispose() };
}

function gradientCanvas(top, bot) {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 256;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, css(top));
  grad.addColorStop(0.75, css(bot));
  g.fillStyle = grad;
  g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
