// WebGL2 renderer: camera background → skinned garment (with scene shading) → forearm occluders.

const VS_BG = `#version 300 es
out vec2 vUv;
void main(){
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
const FS_BG = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uVideo; uniform bool uMirror;
void main(){
  vec2 uv = vec2(uMirror ? 1.0 - vUv.x : vUv.x, 1.0 - vUv.y);
  o = vec4(texture(uVideo, uv).rgb, 1.0);
}`;

const VS_G = `#version 300 es
in vec2 aPos; in vec2 aUv; in vec2 aShade;
uniform vec2 uRes;
out vec2 vUv; out vec2 vScreen; out vec2 vShade;
void main(){
  vUv = aUv; vScreen = aPos / uRes; vShade = aShade;
  gl_Position = vec4(vScreen.x * 2.0 - 1.0, 1.0 - vScreen.y * 2.0, 0.0, 1.0);
}`;
const FS_G = `#version 300 es
precision highp float;
in vec2 vUv; in vec2 vScreen; in vec2 vShade; out vec4 o;
uniform sampler2D uTex, uVideo;
uniform bool uMirror; uniform float uShade, uAlpha, uAo, uWrinkle;
uniform vec2 uRes2; uniform vec4 uArms[4]; uniform float uArmR[4]; uniform int uArmCount;
float luma(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }
// 0 near an arm/hand in front of the shirt, 1 elsewhere: keeps arms from leaking into the shading
float armFade(vec2 px){
  float f = 1.0;
  for (int i = 0; i < 4; i++) {
    if (i >= uArmCount) break;
    vec2 a = uArms[i].xy, b = uArms[i].zw, pa = px - a, ba = b - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1.0), 0.0, 1.0);
    float d = length(pa - ba * h);
    f = min(f, smoothstep(uArmR[i] * 1.1, uArmR[i] * 3.0, d));
  }
  return f;
}
void main(){
  vec4 c = texture(uTex, vUv);               // premultiplied
  vec2 vuv = vec2(uMirror ? 1.0 - vScreen.x : vScreen.x, vScreen.y);
  float local = luma(textureLod(uVideo, vuv, 5.0).rgb);
  float mean  = luma(textureLod(uVideo, vec2(0.5), 12.0).rgb);
  float k = clamp(local / max(mean, 0.05), 0.55, 1.35);
  float af = armFade(vScreen * uRes2);
  c.rgb *= mix(1.0, k, uShade * mix(0.4, 1.0, af));
  // body-shaped ambient occlusion (torso sides, armpits)
  c.rgb *= mix(1.0, vShade.x, uAo);
  // fold transfer: high-pass of the camera brightness = the real wrinkles of the body/clothes underneath
  float fine = luma(textureLod(uVideo, vuv, 1.8).rgb);
  float coarse = luma(textureLod(uVideo, vuv, 4.0).rgb);
  float detail = clamp(fine / max(coarse, 0.04), 0.82, 1.18);
  c.rgb *= mix(1.0, detail, uWrinkle * vShade.y * af);
  o = c * uAlpha;
}`;

// Occluder: draws camera pixels inside a capsule (elbow→wrist / wrist→hand) where the person mask is set
const VS_O = `#version 300 es
in vec2 aCorner;           // 0..1 quad
uniform vec4 uBox;          // x0,y0,x1,y1 px
uniform vec2 uRes;
out vec2 vPx;
void main(){
  vPx = mix(uBox.xy, uBox.zw, aCorner);
  vec2 s = vPx / uRes;
  gl_Position = vec4(s.x * 2.0 - 1.0, 1.0 - s.y * 2.0, 0.0, 1.0);
}`;
const FS_O = `#version 300 es
precision highp float;
in vec2 vPx; out vec4 o;
uniform sampler2D uVideo, uMask;
uniform bool uMirror, uUseMask;
uniform vec2 uRes, uA, uB; uniform float uR, uAlpha;
uniform int uType;                    // 0 = capsule (arms), 1 = neck "U" (half-ellipse + column)
uniform vec2 uRight, uDown; uniform float uRx, uRy, uFeather;
void main(){
  float a;
  if (uType == 1) {
    vec2 q = vPx - uA;                   // uA = centre of collar-corner line
    float lx = dot(q, uRight) / uRx, ly = dot(q, uDown) / uRy;
    float d = ly <= 0.0 ? (abs(lx) - 1.0) * uRx                // column above the collar corners
                        : (length(vec2(lx, ly)) - 1.0) * min(uRx, uRy); // U-shaped neckline
    a = 1.0 - smoothstep(-uFeather, uFeather, d);
  } else {
    vec2 pa = vPx - uA, ba = uB - uA;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
    float d = length(pa - ba * h) - uR;
    a = 1.0 - smoothstep(-uR * 0.35, 0.0, d);
  }
  vec2 s = vPx / uRes;
  vec2 vuv = vec2(uMirror ? 1.0 - s.x : s.x, s.y);
  if (uUseMask) a *= smoothstep(0.35, 0.75, texture(uMask, vuv).r);
  if (a < 0.01) discard;
  o = vec4(texture(uVideo, vuv).rgb, 1.0) * a * uAlpha;
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}
function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
  return { p, u };
}

export class Renderer {
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: true, premultipliedAlpha: true, preserveDrawingBuffer: true });
    if (!gl) throw new Error('WebGL2 is not available on this device/browser.');
    this.gl = gl; this.canvas = canvas;
    this.bg = program(gl, VS_BG, FS_BG);
    this.gp = program(gl, VS_G, FS_G);
    this.op = program(gl, VS_O, FS_O);

    this.videoTex = this._tex(true);
    this.maskTex = this._tex(false);
    this.maskSize = [0, 0];

    // garment buffers
    this.gVao = gl.createVertexArray();
    this.posBuf = gl.createBuffer(); this.uvBuf = gl.createBuffer(); this.idxBuf = gl.createBuffer(); this.shadeBuf = gl.createBuffer();
    // occluder quad
    this.oVao = gl.createVertexArray(); gl.bindVertexArray(this.oVao);
    const qb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, qb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(this.op.p, 'aCorner');
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.emptyVao = gl.createVertexArray();
    this.garment = null;
  }

  _tex(mips) {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    return t;
  }

  resize(w, h) {
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
  }

  setGarment(g) {
    const gl = this.gl;
    if (this.garmentTex) gl.deleteTexture(this.garmentTex);
    this.garmentTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.garmentTex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, g.img);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const ext = gl.getExtension('EXT_texture_filter_anisotropic');
    if (ext) gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, 4);

    gl.bindVertexArray(this.gVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, g.positions.byteLength, gl.DYNAMIC_DRAW);
    let loc = gl.getAttribLocation(this.gp.p, 'aPos');
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.uvBuf);
    gl.bufferData(gl.ARRAY_BUFFER, g.uv, gl.STATIC_DRAW);
    loc = gl.getAttribLocation(this.gp.p, 'aUv');
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.shadeBuf);
    gl.bufferData(gl.ARRAY_BUFFER, g.shade, gl.STATIC_DRAW);
    loc = gl.getAttribLocation(this.gp.p, 'aShade');
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.idxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, g.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    this.garment = g;
  }

  uploadFrame(source) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  /** mask: Uint8Array (w*h) person probability 0..255 */
  uploadMask(mask, w, h) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (this.maskSize[0] !== w || this.maskSize[1] !== h) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, mask);
      this.maskSize = [w, h];
    } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED, gl.UNSIGNED_BYTE, mask);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    this.hasMask = true;
  }

  /**
   * @param {object} opt { mirror, garmentVisible, alpha, shade, occluders:[{a,b,r}], useMask }
   */
  draw(opt) {
    const gl = this.gl, W = this.canvas.width, H = this.canvas.height;
    gl.viewport(0, 0, W, H);
    gl.disable(gl.BLEND);

    // 1. background
    gl.useProgram(this.bg.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.uniform1i(this.bg.u.uVideo, 0); gl.uniform1i(this.bg.u.uMirror, opt.mirror);
    gl.bindVertexArray(this.emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (!this.garment || !opt.garmentVisible || opt.alpha <= 0.001) return;

    // 2. garment
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.gp.p);
    gl.bindVertexArray(this.gVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.garment.positions);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.garmentTex);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.uniform1i(this.gp.u.uTex, 0); gl.uniform1i(this.gp.u.uVideo, 1);
    gl.uniform2f(this.gp.u.uRes, W, H);
    gl.uniform1i(this.gp.u.uMirror, opt.mirror);
    gl.uniform1f(this.gp.u.uShade, opt.shade); gl.uniform1f(this.gp.u.uAlpha, opt.alpha);
    gl.uniform1f(this.gp.u.uAo, opt.ao ?? 0); gl.uniform1f(this.gp.u.uWrinkle, opt.wrinkles ?? 0);
    gl.uniform2f(this.gp.u.uRes2, W, H);
    const arms = (opt.occluders || []).filter(o => o.type !== 'neck').slice(0, 4);
    const av = new Float32Array(16), ar = new Float32Array(4);
    arms.forEach((o, i) => { av.set([o.a[0], o.a[1], o.b[0], o.b[1]], i * 4); ar[i] = o.r; });
    gl.uniform4fv(this.gp.u['uArms[0]'], av); gl.uniform1fv(this.gp.u['uArmR[0]'], ar);
    gl.uniform1i(this.gp.u.uArmCount, arms.length);
    gl.drawElements(gl.TRIANGLES, this.garment.indices.length, gl.UNSIGNED_SHORT, 0);

    // 3. occluders (forearms + hands in front of the shirt)
    if (opt.occluders?.length) {
      gl.useProgram(this.op.p);
      gl.bindVertexArray(this.oVao);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
      gl.uniform1i(this.op.u.uVideo, 0); gl.uniform1i(this.op.u.uMask, 1);
      gl.uniform1i(this.op.u.uMirror, opt.mirror);
      gl.uniform2f(this.op.u.uRes, W, H);
      gl.uniform1f(this.op.u.uAlpha, opt.alpha);
      for (const oc of opt.occluders) {
        gl.uniform1i(this.op.u.uUseMask, !!(opt.useMask && this.hasMask && oc.useMask !== false));
        if (oc.type === 'neck') {
          const { c, right, down, rx, ry, top } = oc;
          gl.uniform1i(this.op.u.uType, 1);
          gl.uniform2f(this.op.u.uA, c[0], c[1]);
          gl.uniform2f(this.op.u.uRight, right[0], right[1]); gl.uniform2f(this.op.u.uDown, down[0], down[1]);
          gl.uniform1f(this.op.u.uRx, rx); gl.uniform1f(this.op.u.uRy, ry); gl.uniform1f(this.op.u.uFeather, oc.feather ?? 2);
          const pts = [[-rx, -top], [rx, -top], [-rx, ry], [rx, ry]].map(([x, y]) => [c[0] + right[0] * x + down[0] * y, c[1] + right[1] * x + down[1] * y]);
          const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
          gl.uniform4f(this.op.u.uBox, Math.min(...xs) - 4, Math.min(...ys) - 4, Math.max(...xs) + 4, Math.max(...ys) + 4);
        } else {
          const { a, b, r } = oc;
          gl.uniform1i(this.op.u.uType, 0);
          gl.uniform2f(this.op.u.uA, a[0], a[1]); gl.uniform2f(this.op.u.uB, b[0], b[1]); gl.uniform1f(this.op.u.uR, r);
          gl.uniform4f(this.op.u.uBox, Math.min(a[0], b[0]) - r, Math.min(a[1], b[1]) - r, Math.max(a[0], b[0]) + r, Math.max(a[1], b[1]) + r);
        }
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    }
    gl.bindVertexArray(null);
  }
}
