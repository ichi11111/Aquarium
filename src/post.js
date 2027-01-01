// 後処理（PC の窓での表示だけ。VR は場面を直接描く）。
// 場面（光の量のまま・MSAA 4）→ 光のにじみ（ブルーム）→ 仕上げ（色のずれ・トーンマッピング・暗部の青み・周辺の減光・粒状感）
import * as THREE from 'three';

const VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// 縮小: まわり 4 点の平均。uCut > 0 のときは、その明るさを超えた分だけを残す（にじみの元）
const DOWN = /* glsl */ `
uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uCut;
varying vec2 vUv;
// 壊れた値（NaN）と大きすぎる値を消す。消さないと、1 点の NaN がにじみで広がる
float ok(float v) { return (v >= 0.0 && v < 60.0) ? v : (v >= 60.0 ? 60.0 : 0.0); }
void main() {
  vec3 c = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    vec2 o = vec2(i < 2 ? -1.0 : 1.0, mod(float(i), 2.0) < 0.5 ? -1.0 : 1.0);
    vec3 s = texture2D(tSrc, vUv + o * uTexel).rgb;
    s = vec3(ok(s.r), ok(s.g), ok(s.b));
    if (uCut > 0.0) {
      float l = max(s.r, max(s.g, s.b));
      s *= max(0.0, l - uCut) / max(l, 1e-4);
    }
    c += s;
  }
  gl_FragColor = vec4(c * 0.25, 1.0);
}`;

// 拡大: 3 × 3 の山形の重みでぼかして、1 段細かい絵へ足す
const UP = /* glsl */ `
uniform sampler2D tSrc; uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tSrc, vUv).rgb * 4.0;
  c += (texture2D(tSrc, vUv + vec2(uTexel.x, 0.0)).rgb + texture2D(tSrc, vUv - vec2(uTexel.x, 0.0)).rgb
      + texture2D(tSrc, vUv + vec2(0.0, uTexel.y)).rgb + texture2D(tSrc, vUv - vec2(0.0, uTexel.y)).rgb) * 2.0;
  c += texture2D(tSrc, vUv + uTexel).rgb + texture2D(tSrc, vUv - uTexel).rgb
     + texture2D(tSrc, vUv + vec2(uTexel.x, -uTexel.y)).rgb + texture2D(tSrc, vUv + vec2(-uTexel.x, uTexel.y)).rgb;
  gl_FragColor = vec4(c / 16.0, 1.0);
}`;

const FINAL = /* glsl */ `
uniform sampler2D tScene; uniform sampler2D tBloom; uniform float uBloom; uniform float uTime; uniform float uAspect;
varying vec2 vUv;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float ok(float v) { return (v >= 0.0 && v < 60.0) ? v : (v >= 60.0 ? 60.0 : 0.0); }
vec3 src(vec2 p) {
  vec3 s = texture2D(tScene, p).rgb;
  return vec3(ok(s.r), ok(s.g), ok(s.b)) + texture2D(tBloom, p).rgb * uBloom;
}
void main() {
  vec2 d = vUv - 0.5;
  vec2 q = d * vec2(uAspect, 1.0);
  float r2 = dot(q, q);
  // レンズの色のずれ: 画面の端ほど、赤と青を逆向きにずらす
  vec2 off = d * r2 * 0.003;
  gl_FragColor = vec4(src(vUv - off).r, src(vUv).g, src(vUv + off).b, 1.0);
  #if defined( TONE_MAPPING )
    gl_FragColor.rgb = toneMapping( gl_FragColor.rgb );
  #endif
  #include <colorspace_fragment>
  vec3 c = gl_FragColor.rgb;
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  c = mix(c * vec3(0.92, 0.96, 1.14), c, smoothstep(0.05, 0.5, l));   // 暗い所を少し青く
  c *= mix(1.0, smoothstep(1.15, 0.25, length(q)), 0.55);              // 周辺の減光
  vec2 px = gl_FragCoord.xy;
  float t = fract(uTime * 7.31);
  c += (hash(px + t * 113.0) + hash(px * 1.37 + t * 71.0) - 1.0) * (0.006 + 0.01 * (1.0 - smoothstep(0.0, 0.35, l)));
  gl_FragColor = vec4(c, 1.0);
}`;

const LEVELS = 5;

export class Post {
  #renderer;
  #scene = new THREE.Scene();
  #camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  #quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  #target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
  #mips = [];
  #down = new THREE.ShaderMaterial({ uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uCut: { value: 0 } }, vertexShader: VERT, fragmentShader: DOWN, depthTest: false, depthWrite: false, toneMapped: false });
  #up = new THREE.ShaderMaterial({ uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } }, vertexShader: VERT, fragmentShader: UP, depthTest: false, depthWrite: false, toneMapped: false, transparent: true, blending: THREE.AdditiveBlending });
  #final = new THREE.ShaderMaterial({ uniforms: { tScene: { value: null }, tBloom: { value: null }, uBloom: { value: 0.05 }, uTime: { value: 0 }, uAspect: { value: 1 } }, vertexShader: VERT, fragmentShader: FINAL, depthTest: false, depthWrite: false });

  /** にじみの元にする明るさの下限（光の量。1 ＝ 白い紙が照明に正対したときの明るさ）と、足す強さ */
  threshold = 1.0;
  strength = 0.05;

  constructor(renderer) {
    this.#renderer = renderer;
    this.#quad.frustumCulled = false;
    this.#scene.add(this.#quad);
    for (let i = 0; i < LEVELS; i++) this.#mips.push(new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false }));
    this.#final.uniforms.tScene.value = this.#target.texture;
    this.#final.uniforms.tBloom.value = this.#mips[0].texture;
  }

  /** w・h は描画先の画素数 */
  setSize(w, h) {
    this.#target.setSize(w, h);
    this.#mips.forEach((m, i) => m.setSize(Math.max(2, w >> (i + 1)), Math.max(2, h >> (i + 1))));
    this.#final.uniforms.uAspect.value = w / h;
  }

  #pass(material, target) {
    this.#quad.material = material;
    this.#renderer.setRenderTarget(target);
    this.#renderer.render(this.#scene, this.#camera);
  }

  render(scene, camera, time) {
    const r = this.#renderer;
    r.setRenderTarget(this.#target);
    r.render(scene, camera);
    const auto = r.autoClear;
    // 縮小を重ねる
    let src = this.#target;
    for (let i = 0; i < LEVELS; i++) {
      const u = this.#down.uniforms;
      u.tSrc.value = src.texture;
      u.uTexel.value.set(0.5 / src.width, 0.5 / src.height);
      u.uCut.value = i === 0 ? this.threshold : 0;
      this.#pass(this.#down, this.#mips[i]);
      src = this.#mips[i];
    }
    // 粗い絵から順に、ぼかして足し戻す
    r.autoClear = false;
    for (let i = LEVELS - 1; i > 0; i--) {
      const u = this.#up.uniforms;
      u.tSrc.value = this.#mips[i].texture;
      u.uTexel.value.set(1 / this.#mips[i].width, 1 / this.#mips[i].height);
      this.#pass(this.#up, this.#mips[i - 1]);
    }
    r.autoClear = auto;
    this.#final.uniforms.uBloom.value = this.strength;
    this.#final.uniforms.uTime.value = time;
    this.#pass(this.#final, null);
  }
}
