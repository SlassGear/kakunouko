/* Generated from slassgear-vi-motion-lab by tools/export-app.mjs. Do not edit by hand. */
import { SGVI } from './mark.js';
const scope = { SGVI, matchMedia: globalThis.matchMedia?.bind(globalThis) };
if ('IntersectionObserver' in globalThis) scope.IntersectionObserver = globalThis.IntersectionObserver;
(root => {
  const V = root.SGVI, K = V.STEEL, NS = 'http://www.w3.org/2000/svg';
  V.MECHS = V.MECHS || {};

  /* ---------- 颜色 ---------- */
  const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const hex = c => '#' + c.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
  const mix = (a, b, t) => { const p = rgb(a), q = rgb(b); return hex(p.map((v, i) => v + (q[i] - v) * t)); };
  V.mix = mix;
  const STEPS = 9;
  const ramp = (a, b, c) => Array.from({ length: STEPS + 1 }, (_, i) => { const t = i / STEPS; return t < .5 ? mix(a, b, t * 2) : mix(b, c, t * 2 - 1); });
  const mats = u => ({
    steel: ramp('#1b1f28', '#3a4353', '#66748b'), dark: ramp('#10131a', '#20262f', '#3d4757'), light: ramp('#3b4557', '#7485a0', '#c3cfdf'),
    sig: ramp(mix(u.c, '#0b0d11', .45), u.c, u.h), glow: ramp(u.c, mix(u.c, u.h, .5), u.h), brass: ramp('#4a3514', '#a06f22', '#e2ac52'), glass: ramp('#141c26', '#243240', '#47596d'),
  });

  /* ---------- 向量 ---------- */
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = a => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const LIGHT = norm([-.5, .78, .52]);
  const euler = (rx, ry, rz) => { // Ry · Rx · Rz
    const r = Math.PI / 180, a = Math.sin(rx * r), b = Math.cos(rx * r), c = Math.sin(ry * r), d = Math.cos(ry * r), e = Math.sin(rz * r), f = Math.cos(rz * r);
    return [d * f + c * a * e, -d * e + c * a * f, c * b, b * e, b * f, -a, -c * f + d * a * e, c * e + d * a * f, d * b];
  };
  const mul = (m, v) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
  const mm = (a, b) => { const o = []; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o.push(a[i * 3] * b[j] + a[i * 3 + 1] * b[j + 3] + a[i * 3 + 2] * b[j + 6]); return o; };

  /* ---------- 凸包：给点就出面，共面三角自动合并 ---------- */
  const hullFaces = pts => {
    const faces = [], seen = new Set(), n = pts.length, eps = 1e-3;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) for (let k = j + 1; k < n; k++) {
      let nn = cross(sub(pts[j], pts[i]), sub(pts[k], pts[i]));
      if (Math.hypot(...nn) < 1e-6) continue;
      nn = norm(nn);
      const d = dot(nn, pts[i]);
      let pos = 0, neg = 0; const on = [];
      for (let m = 0; m < n; m++) { const s = dot(nn, pts[m]) - d; if (s > eps) pos++; else if (s < -eps) neg++; else on.push(m); if (pos && neg) break; }
      if (pos && neg) continue;
      const key = on.join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      if (pos) nn = nn.map(v => -v);
      const c = [0, 1, 2].map(a => on.reduce((s, m) => s + pts[m][a], 0) / on.length);
      const e1 = norm(sub(pts[on[0]], c)), e2 = cross(nn, e1);
      const idx = on.map(m => { const q = sub(pts[m], c); return [Math.atan2(dot(q, e2), dot(q, e1)), m]; }).sort((a, b) => a[0] - b[0]).map(a => a[1]);
      faces.push({ idx, n: nn, decals: [] });
    }
    return faces;
  };

  /* 二维凸包（单调链），逆时针，外侧法线为 (dy, -dx) */
  const outline = P => {
    const p = P.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]), turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const half = L => { const h = []; for (const q of L) { while (h.length > 1 && turn(h.at(-2), h.at(-1), q) <= 0) h.pop(); h.push(q); } h.pop(); return h; };
    return [...half(p), ...half(p.reverse())];
  };

  const DIR = { front: [0, 0, 1], back: [0, 0, -1], right: [1, 0, 0], left: [-1, 0, 0], top: [0, 1, 0], bottom: [0, -1, 0] };
  class Solid {
    constructor(node, verts, faces, mat, o = {}) { Object.assign(this, { node, verts, faces, mat, op: 1, on: true }, o); node.solids.push(this); }
    face(dir) {
      const d = norm(typeof dir === 'string' ? DIR[dir] : dir);
      const f = this.faces.reduce((a, b) => (dot(b.n, d) > dot(a.n, d) ? b : a));
      if (!f.u) {
        f.u = Math.abs(f.n[1]) > .999 ? [1, 0, 0] : norm(cross([0, 1, 0], f.n));
        f.v = cross(f.n, f.u);
        const P = f.idx.map(i => this.verts[i]), U = P.map(p => dot(p, f.u)), W = P.map(p => dot(p, f.v)), mid = a => (Math.min(...a) + Math.max(...a)) / 2;
        const h = dot(P[0], f.n), a = mid(U), b = mid(W);
        f.o = [0, 1, 2].map(i => f.u[i] * a + f.v[i] * b + f.n[i] * h);
      }
      return f;
    }
    /* 贴花坐标：以该面中心为原点，u 向右、v 向上（从外面看）。返回贴花对象，可在 pose 里改 op / fill / rot / dx / dy */
    decal(dir, d) { const f = this.face(dir); const o = { op: 1, rot: 0, c: [0, 0], dx: 0, dy: 0, ...d }; f.decals.push(o); return o; }
    uv(dir, p) { const f = this.face(dir), q = sub(p, f.o); return [dot(q, f.u), dot(q, f.v)]; }
  }
  /* ---------- 去掉埋进别的零件里的那一截 ----------
     两个实体互相插着时不存在分离面，谁先画都会错（穿帮）。同一个节点里的零件相对不动，建好后把插进去、
     本来就看不见的部分沿对方的面切平，两者就只是贴着。切掉的部分必须整个在对方体内，否则不切，要改模型。 */
  const slice = (A, n, d) => { // 按平面 n·x = d 切开：[外侧含切口的点, 内侧含切口的点]
    const h = A.verts.map(v => dot(n, v) - d), out = [], inn = [], edges = new Set();
    A.verts.forEach((v, i) => { if (h[i] > -1e-6) out.push(v); if (h[i] < 1e-6) inn.push(v); });
    for (const f of A.faces) f.idx.forEach((i, k) => { const j = f.idx[(k + 1) % f.idx.length], key = Math.min(i, j) + ',' + Math.max(i, j); if (h[i] * h[j] >= 0 || Math.min(Math.abs(h[i]), Math.abs(h[j])) < 1e-6 || edges.has(key)) return; edges.add(key); const t = h[i] / (h[i] - h[j]), q = A.verts[i].map((v, a) => v + (A.verts[j][a] - v) * t); out.push(q); inn.push(q); });
    return [out, inn];
  };
  const trim = (A, B) => { // 能把 A 埋在 B 里的部分切掉就切，返回是否动了
    for (const f of B.faces) {
      const d = dot(f.n, B.verts[f.idx[0]]), h = A.verts.map(v => dot(f.n, v) - d);
      if (Math.min(...h) > -.05 || Math.max(...h) < .5) continue;
      const [out, inn] = slice(A, f.n, d);
      if (!inn.every(p => B.faces.every(g => dot(g.n, p) - dot(g.n, B.verts[g.idx[0]]) < .3))) continue;
      const faces = hullFaces(out);
      for (const g of faces) { const o = A.faces.find(x => dot(x.n, g.n) > .99999); if (o) { g.decals = o.decals; if (o.u) Object.assign(g, { u: o.u, v: o.v, o: o.o }); } } // 贴花仍按原来的面心定位
      A.verts = out; A.faces = faces;
      return true;
    }
    return false;
  };
  const settle = node => {
    for (const k of node.kids) { // 固定的子节点把零件并进来，才能和这边的一起算
      settle(k);
      if (!k.fixed) continue;
      const m = euler(...k.rot), put = p => mul(m, p).map((v, i) => v + k.at[i]);
      for (const s of k.solids) { s.node = node; s.verts = s.verts.map(put); for (const f of s.faces) { f.n = mul(m, f.n); if (f.u) { f.u = mul(m, f.u); f.v = mul(m, f.v); f.o = put(f.o); } } }
      node.solids.push(...k.solids); k.solids = [];
    }
    const L = node.solids.filter(s => s.mat);
    for (const A of L) for (const B of L) if (A !== B) trim(A, B);
  };

  class Node {
    constructor(at = [0, 0, 0], rot = [0, 0, 0]) { this.at = at.slice(); this.rot = rot.slice(); this.kids = []; this.solids = []; }
  }

  /* ---------- 建模小工具 ---------- */
  const S = {
    R: (u, v, w, h) => [[u - w / 2, v - h / 2], [u + w / 2, v - h / 2], [u + w / 2, v + h / 2], [u - w / 2, v + h / 2]],
    C: (u, v, r, n = 12, off = 0) => V.ngon(n, r, off, u, v),
    /* 斜条警示纹 */
    hazard: (w, h, n, sl = .8) => Array.from({ length: n }, (_, i) => { const s = w / n, x = -w / 2 + i * s; return [[x, -h / 2], [x + s * .5, -h / 2], [x + s * .5 + s * sl * .5, h / 2], [x + s * sl * .5, h / 2]]; }),
    grid: (g, ch, s, u = 0, v = 0) => { const W = g[0].length, H = g.length; return V.pixelRuns(g, { [ch]: 1 }).map(r => S.R(u + (r.x + r.w / 2 - W / 2) * s, v + (H / 2 - r.y - r.h / 2) * s, r.w * s, r.h * s)); },
    /* fixed：相对父节点永远不动，零件建好后并进父节点 */
    g(p, at, rot, fixed = false) { const n = new Node(at, rot); n.fixed = fixed; p.kids.push(n); return n; },
    hull: (p, pts, mat = 'steel', o) => new Solid(p, pts, hullFaces(pts), mat, o),
    box(p, [x, y, z], [w, h, d], mat = 'steel', o = {}) {
      const [tx, tz] = Array.isArray(o.top) ? o.top : [o.top ?? 1, o.top ?? 1], pts = [];
      for (const [sy, kx, kz] of [[-1, 1, 1], [1, tx, tz]]) for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) pts.push([x + (sx * w * kx) / 2, y + (sy * h) / 2, z + (sz * d * kz) / 2 + (sy > 0 ? o.sz || 0 : 0)]);
      return S.hull(p, pts, mat);
    },
    /* 挤出：axis z 用 (x,y)；axis x 用 (z,y)；axis y 用 (x,z) */
    prism(p, poly, axis, a, b, mat, o) { const at = { z: (q, t) => [q[0], q[1], t], x: (q, t) => [t, q[1], q[0]], y: (q, t) => [q[0], t, q[1]] }[axis]; return S.hull(p, [...poly.map(q => at(q, a)), ...poly.map(q => at(q, b))], mat, o); },
    cyl(p, [x, y, z], axis, r, h, n = 10, mat = 'steel', o = {}) {
      const r2 = o.r2 ?? r, pts = [];
      for (const [s, rr] of [[-1, r], [1, r2]]) for (const [a, b] of V.ngon(n, rr, o.off ?? 180 / n)) pts.push(axis === 'z' ? [x + a, y + b, z + (s * h) / 2] : axis === 'x' ? [x + (s * h) / 2, y + a, z + b] : [x + a, y + (s * h) / 2, z + b]);
      return S.hull(p, pts, mat);
    },
    seg(p, a, b, r, n = 6, mat = 'light') {
      const d = norm(sub(b, a)), e = norm(cross(d, Math.abs(d[1]) > .9 ? [1, 0, 0] : [0, 1, 0])), g = cross(d, e), pts = [];
      for (const c of [a, b]) for (const [s, t] of V.ngon(n, r, 180 / n)) pts.push([0, 1, 2].map(i => c[i] + e[i] * s + g[i] * t));
      return S.hull(p, pts, mat);
    },
    /* 弯管：拐角按角平分面斜接，相邻两节只贴着、不互相插 */
    tube(p, pts, r, mat, n = 6) {
      const D = pts.slice(1).map((b, i) => norm(sub(b, pts[i])));
      return D.map((d, i) => {
        const e = norm(cross(d, Math.abs(d[1]) > .9 ? [1, 0, 0] : [0, 1, 0])), g = cross(d, e), out = [];
        for (const [c, q] of [[pts[i], D[i - 1]], [pts[i + 1], D[i + 1]]]) { const m = q ? norm(d.map((v, a) => v + q[a])) : d; for (const [s, t] of V.ngon(n, r, 180 / n)) { const w = e.map((v, a) => v * s + g[a] * t), k = -dot(w, m) / dot(d, m); out.push(w.map((v, a) => c[a] + v + d[a] * k)); } }
        return S.hull(p, out, mat);
      });
    },
    ball(p, [x, y, z], r, mat) { const pts = [[x, y + r, z], [x, y - r, z]]; for (const l of [-45, 0, 45]) for (const [a, b] of V.ngon(8, r * Math.cos((l * Math.PI) / 180), 22.5)) pts.push([x + a, y + r * Math.sin((l * Math.PI) / 180), z + b]); return S.hull(p, pts, mat); },
    /* 双面薄片：玻璃、全息、光束。flat 为固定颜色，不受光 */
    plane(p, pts, flat, o = {}) { const n = norm(cross(sub(pts[1], pts[0]), sub(pts[2], pts[0]))), idx = pts.map((_, i) => i); return new Solid(p, pts, [{ idx, n, decals: [] }, { idx: idx.slice().reverse(), n: n.map(v => -v), decals: [] }], null, { flat, ...o }); },
    line: (p, pts, stroke, sw = 1.4, o = {}) => new Solid(p, pts, [], null, { line: true, stroke, sw, ...o }),
  };

  /* ---------- 节奏 ---------- */
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const T = {
    clamp,
    seg: (t, a, b) => clamp((t - a) / (b - a)),
    ease: x => x * x * (3 - 2 * x),
    // 0→1，先快后慢冲过头 11% 再回落，和母徽拨齿同一条曲线
    snap: x => (x <= 0 ? 0 : x >= 1 ? 1 : x < .7 ? 1.11 * (1 - (1 - x / .7) ** 3) : 1.11 - .11 * T.ease((x - .7) / .3)),
    // 拨齿：每 beat 秒走 1 格，只在开头 40% 动
    tick: (t, beat = 1.4) => Math.floor(t / beat) + T.snap((t % beat) / (beat * .4)),
    // a 升到 1，停住，c–d 回 0
    hold: (t, a, b, c, d) => T.snap(clamp((t - a) / (b - a))) * (1 - T.ease(clamp((t - c) / (d - c)))),
    pulse: (t, beat, w = .3) => { const x = (((t % beat) + beat) % beat) / beat; return x < w ? 1 - x / w : 0; },
  };
  V.S3 = S; V.T3 = T;

  /* ---------- 渲染器 ---------- */
  class Mech {
    constructor(id, host, o = {}) {
      const def = V.MECHS[id], u = V.unit(id);
      Object.assign(this, { id, def, u, o, host, mats: mats(u) });
      this.home = { yaw: -28, pitch: 14, ...def.view, ...o.view };
      this.yaw = this.home.yaw; this.pitch = this.home.pitch; this.ty = this.yaw; this.tp = this.pitch;
      this.lean = [0, 0]; this.leanTo = [0, 0]; this.vy = 0;
      this.t = 0; this.a = -1; this.open = false; this.pool = []; this.last = 0; this.raf = 0; this.visible = true;
      this.root = new Node(); this.under = [];
      this.pose = def.build({ ...S, root: this.root, under: (pts, stroke, sw = 1, op = 1, close = false) => { const l = { pts, stroke, sw, op, close }; this.under.push(l); return l; } }, u, T);
      settle(this.root);
      this.list = []; const walk = n => { this.list.push(...n.solids); n.kids.forEach(walk); }; walk(this.root);
      const s = (this.svg = document.createElementNS(NS, 'svg'));
      s.setAttribute('viewBox', o.viewBox || '-160 -160 320 320'); s.setAttribute('class', 'sg-mech');
      // 嵌在铭牌里时，铭牌自己的标签已经说清楚了
      if (o.interactive === false) s.setAttribute('aria-hidden', 'true');
      else { s.setAttribute('role', 'button'); s.setAttribute('aria-label', `SG-${id} ${u.name} 3D 机体。拖拽或方向键旋转，点击或回车：${u.act}`); }
      if (o.interactive !== false) s.setAttribute('tabindex', '0');
      if (o.box) ['x', 'y', 'width', 'height'].forEach((k, i) => s.setAttribute(k, o.box[i])); // 嵌进另一张 SVG 里用
      host.appendChild(s);
      if (o.interactive !== false) this.bind();
      if ('IntersectionObserver' in root) { this.io = new IntersectionObserver(e => { this.visible = e[e.length - 1].isIntersecting; this.wake(); }); this.io.observe(s); }
      this.frame(); this.wake();
    }
    reduced() { return V.reduced(this.svg); }
    /* 触发机械动作；减少动态时直接切到「展开」定格，再点一次收回 */
    act() {
      if (this.reduced()) { this.open = !this.open; this.a = this.open ? this.def.hold : -1; this.frame(); return; }
      if (this.a < 0) { this.a = 0; this.wake(); }
    }
    look(yaw, pitch) {
      // 就近转过去，不绕远路
      this.ty = this.yaw + ((((yaw - this.yaw) % 360) + 540) % 360) - 180; this.tp = pitch; this.vy = 0;
      if (this.reduced()) { this.yaw = this.ty; this.pitch = this.tp; this.frame(); } else this.wake();
    }
    reset() { this.look(this.home.yaw, this.home.pitch); }
    bind() {
      const s = this.svg; let drag = null;
      s.addEventListener('pointerdown', e => { if (e.button) return; drag = { x: e.clientX, y: e.clientY, moved: 0 }; s.setPointerCapture(e.pointerId); s.classList.add('is-drag'); this.vy = 0; });
      s.addEventListener('pointermove', e => {
        if (drag) {
          const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.x = e.clientX; drag.y = e.clientY; drag.moved += Math.abs(dx) + Math.abs(dy);
          if (drag.moved > 5) { this.yaw = this.ty = this.ty + dx * .55; this.pitch = this.tp = clamp(this.tp + dy * .4, -18, 62); this.vy = dx * .55; this.lean = [0, 0]; this.leanTo = [0, 0]; if (this.reduced()) this.frame(); }
        } else { const r = s.getBoundingClientRect(); this.leanTo = this.reduced() ? [0, 0] : [((e.clientX - r.left) / r.width - .5) * 16, ((e.clientY - r.top) / r.height - .5) * 9]; }
        this.wake();
      });
      const end = e => { if (!drag) return; const tap = drag.moved <= 5 && e.type === 'pointerup'; drag = null; s.classList.remove('is-drag'); if (tap) this.act(); else if (!this.reduced()) this.ty += clamp(this.vy * 6, -70, 70); this.wake(); };
      s.addEventListener('pointerup', end); s.addEventListener('pointercancel', end);
      s.addEventListener('pointerleave', () => { this.leanTo = [0, 0]; this.wake(); });
      s.addEventListener('keydown', e => {
        const k = { ArrowLeft: [-15, 0], ArrowRight: [15, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[e.key];
        if (k) { e.preventDefault(); this.ty += k[0]; this.tp = clamp(this.tp + k[1], -18, 62); if (this.reduced()) { this.yaw = this.ty; this.pitch = this.tp; this.frame(); } else this.wake(); }
        else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.act(); } else if (e.key === 'Home') { e.preventDefault(); this.reset(); }
      });
    }
    wake() { if (!this.raf && !this.dead) { this.last = 0; this.raf = requestAnimationFrame(n => this.step(n)); } }
    step(now) {
      this.raf = 0;
      if (this.dead || !this.visible) return;
      const red = this.reduced(), moving = Math.abs(this.ty - this.yaw) + Math.abs(this.tp - this.pitch) + Math.abs(this.leanTo[0] - this.lean[0]) + Math.abs(this.leanTo[1] - this.lean[1]) > .05;
      if (red) { if (this.a >= 0 && !this.open) this.a = -1; this.lean = [0, 0]; this.leanTo = [0, 0]; this.yaw = this.ty; this.pitch = this.tp; this.frame(); return; }
      if (this.open) { this.open = false; this.a = -1; }
      const busy = moving || this.a >= 0, idle = this.o.idle !== false;
      const dt = this.last ? Math.min(.05, (now - this.last) / 1000) : 0;
      // 待机只要约 20 帧；有人在转它或正在做动作时才跑满
      if (busy || !this.last || now - this.last >= 48) {
        const real = this.last ? Math.min(.1, (now - this.last) / 1000) : 0;
        this.last = now;
        if (idle) this.t += real;
        if (this.a >= 0) { this.a += real; if (this.a >= this.def.dur) this.a = -1; }
        const k = 1 - Math.exp(-dt * 9);
        this.yaw += (this.ty - this.yaw) * k; this.pitch += (this.tp - this.pitch) * k;
        for (const i of [0, 1]) this.lean[i] += (this.leanTo[i] - this.lean[i]) * k;
        this.frame();
      }
      if (busy || idle) this.raf = requestAnimationFrame(n => this.step(n));
    }
    frame() {
      const { def } = this;
      this.pose(this.t, this.a);
      const D = 1000, sc = def.scale || 1, cy = def.cy || 0;
      const R = mm(euler(this.pitch + this.lean[1], 0, 0), euler(0, this.yaw + this.lean[0], 0));
      const cam = [R[6] * D, R[7] * D, R[8] * D], off = [0, cy, 0];
      const proj = p => { const q = mul(R, p), k = (sc * D) / (D - q[2]); return [q[0] * k, -q[1] * k]; };
      // 场景图 → 世界坐标
      const walk = (n, M, P) => {
        const m = mm(M, euler(...n.rot)), p = mul(M, n.at).map((v, i) => v + P[i]);
        for (const s of n.solids) {
          if (!s.on || s.op <= .01) { s.live = false; continue; }
          s.live = true; s.m = m; s.p = p;
          s.w = s.verts.map(v => { const q = mul(m, v); return [q[0] + p[0], q[1] + p[1], q[2] + p[2]]; });
          s.s = s.w.map(proj);
          let a = 1e9, b = 1e9, c = -1e9, d = -1e9, x = 0, y = 0, z = 0;
          for (const q of s.s) { if (q[0] < a) a = q[0]; if (q[0] > c) c = q[0]; if (q[1] < b) b = q[1]; if (q[1] > d) d = q[1]; }
          for (const q of s.w) { x += q[0]; y += q[1]; z += q[2]; }
          s.bb = [a - 1, b - 1, c + 1, d + 1];
          const L = s.w.length; s.far = Math.hypot(x / L - cam[0], y / L - cam[1], z / L - cam[2]);
          for (const f of s.faces) { f.wn = mul(m, f.n); f.wd = dot(f.wn, s.w[f.idx[0]]); f.cam = dot(f.wn, cam) - f.wd; }
        }
        for (const k of n.kids) walk(k, m, p);
      };
      walk(this.root, [1, 0, 0, 0, 1, 0, 0, 0, 1], off);

      const L = this.list.filter(s => s.live).sort((a, b) => b.far - a.far);
      for (const s of L) { s.pre = []; s.mark = 0; s.h = null; }
      const apart = (A, B) => { // 投影轮廓的分离轴：A 的某条边把 B 整个隔在外面
        const h = (A.h ||= outline(A.s)), n = h.length;
        if (n < 3) return false;
        for (let i = 0; i < n; i++) {
          const p = h[i], q = h[(i + 1) % n], x = q[1] - p[1], y = p[0] - q[0], lim = .3 * Math.hypot(x, y); let out = true;
          for (const v of B.s) if ((v[0] - p[0]) * x + (v[1] - p[1]) * y < -lim) { out = false; break; }
          if (out) return true;
        }
        return false;
      };
      const best = (A, B) => { // A 的哪张面把 B 分得最开
        let top = -1e9, f0 = null;
        for (const f of A.faces) { let lo = 1e9; for (const v of B.w) { const d = f.wn[0] * v[0] + f.wn[1] * v[1] + f.wn[2] * v[2] - f.wd; if (d < lo) { lo = d; if (lo <= top) break; } } if (lo > top) { top = lo; f0 = f; } }
        return [top, f0];
      };
      for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
        const A = L[i], B = L[j], a = A.bb, b = B.bb;
        if (a[0] > b[2] || b[0] > a[2] || a[1] > b[3] || b[1] > a[3]) continue;
        if (apart(A, B) || apart(B, A)) continue; // 包围盒相交但轮廓没碰到：不产生约束，免得凑出假的环
        const [da, fa] = best(A, B), [db, fb] = best(B, A);
        if (!fa && !fb) { B.pre.push([A, 0]); continue; }
        const bInFront = da >= db ? fa.cam > 0 : fb.cam <= 0;
        const w = A.mat && B.mat ? Math.max(da, db) : Math.min(0, da, db); // 间隙越大越可信；光面、线条这类半透明的排不下时先让步
        if (bInFront) B.pre.push([A, w]); else A.pre.push([B, w]);
      }
      // 拓扑排序：远的优先；遇到互相遮挡的环，剪掉环里间隙最小（最不可信）的那条
      const order = [], left = new Set(L); let cut = 0;
      const free = s => { for (const e of s.pre) if (e[0].mark === 0) return false; return true; };
      while (left.size) {
        let go = false;
        for (const s of left) if (free(s)) { s.mark = 1; order.push(s); left.delete(s); go = true; break; }
        if (go) continue;
        const trail = [], at = new Map(); let s = left.values().next().value;
        while (!at.has(s)) { at.set(s, trail.length); const e = s.pre.find(x => x[0].mark === 0); trail.push([s, e]); s = e[0]; }
        const [o, e] = trail.slice(at.get(s)).reduce((x, y) => (y[1][1] < x[1][1] ? y : x));
        if (e[1] > 1) cut++; // 自检用：本来可信却只能剪掉的遮挡关系
        o.pre.splice(o.pre.indexOf(e), 1);
      }

      // 出图
      const F = V.f, path = (P, close = true) => { let d = 'M'; for (let i = 0; i < P.length; i++) d += (i ? 'L' : '') + F(P[i][0]) + ' ' + F(P[i][1]); return close ? d + 'Z' : d; };
      let n = 0;
      const put = (d, fill, stroke, sw, op) => {
        let e = this.pool[n];
        if (!e) { e = this.pool[n] = { el: document.createElementNS(NS, 'path') }; e.el.setAttribute('stroke-linejoin', 'round'); e.el.setAttribute('stroke-linecap', 'round'); this.svg.appendChild(e.el); }
        n++;
        const set = (k, v) => { if (e[k] !== v) { e[k] = v; e.el.setAttribute(k, v); } };
        set('d', d); set('fill', fill || 'none'); set('stroke', stroke || 'none'); if (stroke) set('stroke-width', sw); set('opacity', op >= 1 ? '1' : op.toFixed(2)); set('display', 'inline');
      };
      for (const l of this.under) if (l.op > .01) put(path(l.pts.map(p => proj([p[0], p[1] + cy, p[2]])), l.close), l.fill, l.stroke, l.sw, l.op);
      const lit = mul([R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]], LIGHT); // 光固定在画面上
      for (const s of order) {
        if (s.line) { put(path(s.s, !!s.close), 'none', s.stroke, s.sw, s.op); continue; }
        const vis = s.faces.filter(f => f.cam > 0);
        if (s.mat && s.op >= 1) put(vis.map(f => path(f.idx.map(i => s.s[i]))).join(''), K.edge, K.edge, 2.6, 1); // 硬朗外轮廓
        for (const f of vis) {
          let fill = s.flat, edge = s.stroke, sw = s.sw || 1;
          if (s.mat) { const i = clamp(Math.round((dot(f.wn, lit) * .52 + .46) * STEPS), 0, STEPS), r = this.mats[s.mat]; fill = r[i]; edge = r[Math.min(STEPS, i + 1)]; sw = .7; }
          put(path(f.idx.map(i => s.s[i])), fill, edge, sw, s.op);
          for (const d of f.decals) {
            if (d.op <= .01) continue;
            const c = Math.cos((d.rot * Math.PI) / 180), q = Math.sin((d.rot * Math.PI) / 180);
            const at = ([a, b]) => {
              let x = a - d.c[0], y = b - d.c[1]; [x, y] = [x * c - y * q + d.c[0] + d.dx, x * q + y * c + d.c[1] + d.dy];
              const w = mul(s.m, [0, 1, 2].map(i => f.o[i] + f.u[i] * x + f.v[i] * y));
              return proj([w[0] + s.p[0], w[1] + s.p[1], w[2] + s.p[2]]);
            };
            if (d.line) put((Array.isArray(d.line[0][0]) ? d.line : [d.line]).map(l => path(l.map(at), !!d.close)).join(''), 'none', d.stroke, d.sw || 1.2, d.op * s.op);
            else put(d.polys.map(p => path(p.map(at))).join(''), d.fill, d.stroke, d.sw || 1, d.op * s.op);
          }
        }
      }
      for (let i = n; i < this.pool.length; i++) { const e = this.pool[i]; if (e.display !== 'none') { e.display = 'none'; e.el.setAttribute('display', 'none'); } }
      this.count = { solids: order.length, paths: n, cut };
    }
    destroy() { this.dead = true; cancelAnimationFrame(this.raf); this.io?.disconnect(); this.svg.remove(); }
  }
  /* 减少动态：系统设置，或任一祖先带 data-motion="reduce"（展厅的模拟开关） */
  const mq = root.matchMedia ? root.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  V.reduced = el => mq.matches || !!el.closest('[data-motion="reduce"]');
  V.mech = (id, host, o) => new Mech(id, host, o);
})(scope);
SGVI.MECHS['00'] = {
  view: { yaw: -30, pitch: 14 }, scale: 1.06, cy: 4, dur: 6.4, hold: 2.6,
  build(S, u, T) {
    const V = SGVI, G = V.GRID, A = V.AGENT, { box, R, C } = S, r = S.root, am = u.c;
    // 底座与四角
    const base = box(r, [0, -107, 4], [136, 16, 136]); for (const s of [-1, 1]) box(r, [s * 73, -107, 4], [10, 16, 106]);
    const bars = [-50, 0, 50].map(x => base.decal('front', { polys: [R(x, 0, 24, 4)], fill: am }));
    for (const x of [-77, 77]) for (const z of [-58, 66]) box(r, [x, -104, z], [18, 22, 18], 'steel', { top: .8 }).decal(z > 0 ? 'front' : 'back', { polys: [R(0, -2, 5, 5)], fill: z > 0 ? V.STEEL.shade : am });
    // 塔身
    box(r, [0, -76, -34], [118, 46, 60], 'dark');
    const mid = box(r, [0, -12, -36], [104, 82, 54]);
    const up = S.prism(r, [[-52, 29], [52, 29], [52, 58], [32, 84], [-32, 84], [-52, 58]], 'z', -62, -12, 'steel');
    box(r, [-60, 6, -36], [16, 60, 40], 'steel', { top: [.7, .8] }); box(r, [60, 18, -36], [16, 72, 40], 'steel', { top: [.7, .8] });
    box(r, [0, 90, -36], [50, 13, 34], 'steel', { top: .84 }).decal('front', { polys: [R(0, 0, 22, 3)], fill: am });
    // 观察窗：熏黑玻璃后面两枚齿轮
    const win = S.prism(r, [[-29, 33], [29, 33], [29, 66], [19, 78], [-19, 78], [-29, 66]], 'z', -12, -7, 'light');
    win.decal('front', { polys: [[[-25, -19], [25, -19], [25, 10], [17, 19], [-17, 19], [-25, 10]]], fill: '#10161e' });
    const g1 = win.decal('front', { polys: [V.gear(7, 10, 8, 9, 3)], fill: '#3a4658', c: [9, 3] }), g2 = win.decal('front', { polys: [V.gear(5, 7.4, 8, -8, -10)], fill: '#2c3644', c: [-8, -10] });
    win.decal('front', { line: [[[-22, 2], [-8, 16]], [[-22, -5], [-1, 16]]], stroke: '#7b8fa6', sw: 1, op: .5 });
    for (const x of [-38, 38]) up.decal('front', { polys: [R(x, 0, 2.4, 14)], fill: am });
    // 三联屏
    const scr = (x, y, w, h) => { const b = box(r, [x, y, -4.7], [w, h, 8.4], 'light'); b.decal('front', { polys: [R(0, 0, w - 5, h - 5)], fill: '#1b1509' }); return b; };
    const s1 = scr(0, 18, 50, 23), s2 = scr(-24, -8, 40, 24), s3 = scr(24, -8, 40, 24);
    const wave = s1.decal('front', { line: [[-20, -5], [-13, -1], [-8, -3], [0, 6], [6, 0], [11, 2]], stroke: am, sw: 1.6 });
    s1.decal('front', { polys: [R(17, 5, 5, 1.6), R(17, 1, 5, 1.6), R(17, -3, 5, 1.6)], fill: am });
    s2.decal('front', { line: [C(-7, 0, 6.4, 10)], close: true, stroke: am, sw: 1.4 }); const sweep = s2.decal('front', { line: [[-7, 0], [-7, 6.4]], stroke: u.h, sw: 1.6, c: [-7, 0] });
    s2.decal('front', { polys: [R(9, 5, 10, 1.6), R(9, 1.6, 10, 1.6), R(9, -1.8, 7, 1.6), R(9, -5.2, 10, 1.6)], fill: am });
    const load = [3, 5, 7, 10, 13].map((h, i) => s3.decal('front', { polys: [R(-11 + i * 5, -7 + h / 2, 3, h)], fill: am }));
    // 跳线交换板
    const jack = box(r, [0, -36, -3], [94, 24, 12]);
    const jl = [-36, -24, -12, 0, 14, 26].map(x => jack.decal('front', { polys: [R(x, 7, 3.4, 3.4)], fill: am }));
    jack.decal('front', { polys: [-36, -24, -12, 0, 14, 26].map(x => R(x, -3, 7, 10)), fill: '#0f1218' });
    [[-36, -24], [-12, 0], [14, 26]].forEach(([a, b]) => S.tube(r, [[a, -39, 4], [(a + b) / 2, -52, 8], [b, -39, 4]], 1.8, 'light', 5));
    // 右侧脐带缆
    for (const [k, y] of [[0, 14], [1, 0]]) { const z = -4 - k * 11; S.tube(r, [[44, -34 - k * 8, -1.4 - k * 2.6], [66 + k * 5, -28 + y, -2 - k * 7], [82 + k * 3, -50, z], [76, -84, z - 1], [73, -100, z - 1]], 4.2, 'dark'); box(r, [82 + k * 3, -50, z], [13.6, 4, 10.6], 'brass'); }
    // 左肩审批拨闸
    box(r, [-63, 58, -30], [22, 24, 20]).decal('front', { polys: S.hazard(16, 14, 3), fill: am });
    const lever = S.g(r, [-62, 70, -30], [0, 0, 18]); S.seg(lever, [0, 1, 0], [0, 12, 0], 2, 6, 'light'); S.seg(lever, [0, 12, 0], [0, 26, 0], 3.4, 6, 'brass');
    // 信标
    S.cyl(r, [0, 102, -36], 'y', 5, 12, 6); for (const s of [-1, 1]) box(r, [s * 8.8, 104, -36], [8.4, 3, 4], 'light'); const lamp = S.cyl(r, [0, 115, -36], 'y', 3.6, 14, 6, 'glow');
    // 背面：散热窗与检修梯
    for (const [s, y] of [[up, -3], [mid, 4]]) { s.decal('back', { polys: [R(-18, y, 46, 34)], fill: '#14171d' }); s.decal('back', { line: [-12, -6, 0, 6, 12].map(d => [[-38, y + d], [2, y + d]]), stroke: '#434c5e', sw: 2 }); }
    for (const x of [22, 36]) S.seg(r, [-x, -96, -66], [-x, 62, -66], 1.6, 4, 'brass'); for (let y = -88; y < 60; y += 14) S.seg(r, [-34.5, y, -66], [-23.5, y, -66], 1.1, 4, 'brass');
    // 三具休眠棺：头高脚低朝观众倾斜，盖子铰在后上缘，代理模块平时躺着
    const pods = [['claude', 'C', A.claude], ['codex', 'X', A.codex], ['agy', 'A', A.agy]].map(([k, ch, col], i) => {
      const p = S.g(r, [(i - 1) * 48, -80, 38], [24, 0, 0], true);
      box(p, [0, -5, 0], [40, 14, 62]).decal('front', { polys: [R(0, 0, 10, 4)], fill: am });
      const tub = box(p, [0, 4, 1], [36, 4, 56], 'light'), inner = tub.decal('top', { polys: [R(0, 0, 30, 48)], fill: '#1b1509' }), glow = tub.decal('top', { polys: [R(0, 0, 30, 48)], fill: am, op: .5 });
      const plate = S.g(p, [0, 7.4, 22], [-90, 0, 0]);
      const card = box(plate, [0, 13, 0], [25, 26, 2.4], 'dark'); for (const f of ['front', 'back']) card.decal(f, { polys: S.grid(G[k], ch, 4), fill: col });
      const lid = S.g(p, [0, 7, -28], [0, 0, 0]);
      const top = box(lid, [0, 3.5, 28.5], [38, 7, 57], 'steel', { top: [.82, .9] });
      top.decal('top', { polys: [R(0, -8, 22, 20)], fill: '#14171d' }); top.decal('top', { polys: S.grid(G[k], ch, 3, 0, -8), fill: col }); top.decal('bottom', { polys: [R(0, 0, 28, 44)], fill: am, op: .35 });
      return { plate, lid, glow, card };
    });
    // 地面定位圈
    S.under(V.ngon(24, 122).map(([x, z]) => [x, -115, z]), u.c, 1, .22, true); S.under(V.ngon(24, 112).map(([x, z]) => [x, -115, z]), '#6b7a91', .8, .22, true);
    return (t, a) => {
      const on = a >= 0;
      g1.rot = T.tick(t) * 45; g2.rot = -T.tick(t) * 45 + 22;
      sweep.rot = -T.tick(t, 1.4) * 45; lamp.op = 1; lamp.mat = T.pulse(t, 2.8, .4) > 0 || on ? 'glow' : 'sig';
      load.forEach((d, i) => (d.op = .55 + .45 * (Math.floor(t / 1.4 + i * 2) % 3 > 0)));
      jl.forEach((d, i) => (d.op = on ? (Math.floor(a * 8) % 6 === i || a > 1.2 ? 1 : .35) : Math.floor(t / 1.4) % 6 === i ? 1 : .5));
      wave.dy = on ? Math.sin(a * 9) * 1.4 : 0;
      lever.rot[2] = 18 - 46 * (on ? T.hold(a, 0, .35, 5.6, 6.2) : 0);
      pods.forEach((p, i) => {
        // 平时左开右闭；动作：三具依次开盖，模块立起，再依次躺回
        const s = on ? T.hold(a, .4 + i * .45, 1.1 + i * .45, 4.2 + i * .3, 5 + i * .3) : 0, rest = i ? 0 : 1;
        const lid = Math.max(s, rest); p.lid.rot[0] = -78 * lid; p.card.on = lid > .06; // 盖着时模块在盖子里，看不见
        const up = on ? T.hold(a, 1 + i * .45, 1.8 + i * .45, 3.7 + i * .3, 4.3 + i * .3) : 0;
        p.plate.rot[0] = -90 + 66 * up; p.plate.at[1] = 7.4 + 3 * up + (up > .9 ? Math.max(0, Math.sin((a - i * .3) * 6)) * 1.6 : 0);
        p.glow.op = lid * (.42 + .1 * Math.sin(t * 1.6)); bars[i].op = Math.max(.4, lid);
      });
    };
  },
};
SGVI.MECHS['01'] = {
  view: { yaw: -24, pitch: 10 }, scale: 1.12, cy: -2, dur: 7, hold: 2.4,
  build(S, u, T) {
    const V = SGVI, { box, R } = S, r = S.root, red = u.c;
    // 腿脚
    for (const s of [-1, 1]) {
      box(r, [s * 33, -103, 0], [40, 18, 40], 'steel', { top: [.6, .55] });
      for (const k of [-1, 0, 1]) box(r, [s * 33 + k * 14, -106, k ? 27.6 : 29.1], [12, 12, k ? 15 : 18], 'light', { top: [.75, .55], sz: -3 });
      box(r, [s * 33, -105, -25], [22, 13, 12], 'dark');
      box(r, [s * 32, -73.3, -1], [27, 41.4, 24], 'steel', { top: [.9, 1.1] });
      const guard = S.hull(r, [[s * 32 - 11, -88, 11.3], [s * 32 + 11, -88, 11.3], [s * 32 + 13, -56, 12.3], [s * 32 - 13, -56, 12.3], [s * 32, -90, 18], [s * 32 - 5, -54, 20], [s * 32 + 5, -54, 20], [s * 32, -47, 13]]); void guard;
      for (const e of [-1, 1]) box(r, [s * 32 + e * 11, -40, 1], [4, 25, 25], 'light', { top: .9 });
      S.cyl(r, [s * 32, -40, 1], 'x', 11, 18, 10, 'dark'); S.cyl(r, [s * 19 - s * 1.5, -40, 1], 'x', 11, 3, 10, 'dark'); S.cyl(r, [s * 45.8, -40, 1], 'x', 11, 1.6, 10, 'dark').decal(s < 0 ? 'left' : 'right', { polys: [S.C(0, 0, 6)], fill: '#6b7a91' });
      box(r, [s * 28, -11.2, 2], [27, 32.4, 28], 'steel', { top: [.8, .9] }).decal('front', { polys: [R(s * 7, 3.2, 2, 18)], fill: red });
    }
    // 腰胯、胸
    box(r, [0, 2, 2], [22, 28, 22], 'steel', { top: [1.7, 1.2] }); box(r, [0, 20, 0], [30, 9, 20], 'dark');
    const chest = S.hull(r, [[-30, 25, -20], [30, 25, -20], [48, 44, -20], [44, 70, -20], [-44, 70, -20], [-48, 44, -20], [-20, 28, 22], [20, 28, 22], [38, 44, 26], [34, 66, 16], [-34, 66, 16], [-38, 44, 26]]);
    const engine = [-22, 22].map(x => chest.decal([0, -.15, 1], { polys: [5, 0, -5].map(y => [[x - 9, y - 1.4 - Math.sign(x) * -1.5], [x + 9, y - 1.4 - Math.sign(x) * 1.5], [x + 9, y + 1.4 - Math.sign(x) * 1.5], [x - 9, y + 1.4 - Math.sign(x) * -1.5]]), fill: red }));
    // 胸甲护板跟着胸口的折线分上下两片，贴在外面
    S.hull(r, [[-13, 28, 22.1], [13, 28, 22.1], [15, 44, 26.1], [-15, 44, 26.1], [-9, 28, 26], [9, 28, 26], [10, 44, 31], [-10, 44, 31]], 'light');
    S.hull(r, [[15, 44, 26.1], [-15, 44, 26.1], [9, 60, 18.8], [-9, 60, 18.8], [10, 44, 31], [-10, 44, 31], [9, 60, 21], [-9, 60, 21]], 'light');
    chest.decal('back', { line: [[[-34, 18], [34, 18]], [[0, 18], [0, -14]]], stroke: '#1b1f28', sw: 1.4 });
    for (const s of [-1, 1]) { box(r, [s * 24, 73, -4], [18, 9, 24], 'steel', { top: [.7, .8] }); box(r, [s * 26, 3, 3], [15, 14, 22], 'dark', { top: [.8, 1] }); }
    // 沉头独眼
    const head = S.g(r, [0, 78, 4]);
    box(head, [0, 0, 0], [26, 18, 24], 'steel', { top: [.72, .7] }); box(head, [0, -2, 11.6], [20, 7, 3], 'dark'); const eye = box(head, [0, -2, 13.6], [16, 2.8, 1.4], 'sig'); box(head, [0, 10.5, 0], [7, 3, 18], 'light');
    // 背部双引擎槽
    for (const x of [-22, 22]) { const b = box(r, [x, 46, -26], [22, 30, 11], 'dark'); b.decal('back', { polys: [6, 0, -6].map(y => R(0, y, 13, 2.6)), fill: red }); }
    // 左肩与五格色板厚盾
    box(r, [-61.7, 60, -8.5], [27, 26, 27], 'steel', { top: [.66, .7] });
    const sh = S.g(r, [-74, 40, 5]);
    box(sh, [6, -5.1, -6.1], [12, 23.8, 12], 'dark');
    S.prism(sh, [[-27, 14], [-12, 28], [5, 26], [9, 4], [7, -46], [-8, -78], [-24, -78], [-33, -50], [-32, -6]], 'z', 0, 18, 'steel').decal('back', { polys: [-1, 0, 1, 2, 3].map(i => R(2, 24 - i * 13, 11, 10)), fill: '#4f5563', stroke: '#0b0d11' });
    S.hull(sh, [[-31, 0, 18.1], [-27, 13, 18.1], [-12, 27, 18.1], [4, 25, 18.1], [-24, 6, 24], [-12, 20, 24], [1, 19, 24], [-22, 0, 24]], 'light');
    const plate = S.prism(sh, [[-20, -1], [-18, 6], [2, 14], [1, -44], [-12, -60], [-22, -50], [-23, 0]], 'z', 18.2, 23, 'dark');
    const cols = ['#e8dccb', '#b4bcc8', '#8d8a8c', '#4f5563', '#1c212a'], chips = cols.map((c, i) => plate.decal('front', { polys: [R(-5 - i * .9, 24 - i * 12, 11, 10)], fill: c, stroke: '#0b0d11', sw: 1 }));
    plate.decal('front', { polys: [[[5, 33], [9, 34], [6, -26], [2, -30]]], fill: red });
    // 右臂：裸露液压骨骼 + 三指校准爪
    const arm = S.g(r, [60, 58, 2]);
    S.cyl(arm, [0, 0, 0], 'z', 12, 24, 10, 'steel').decal('front', { polys: [S.C(0, 0, 6)], fill: '#9fb0c7' });
    S.seg(arm, [2, -12, 3.4], [10.6, -34, 5.6], 3.6, 6, 'brass'); S.seg(arm, [9.4, -11, -3], [15.3, -33.6, 1.2], 2.8, 6, 'light');
    const fore = S.g(arm, [13, -43, 5]);
    S.cyl(fore, [0, 0, 0], 'z', 8.5, 17, 8, 'steel').decal('front', { polys: [S.C(0, 0, 4)], fill: '#9fb0c7' });
    S.seg(fore, [2.9, -9.8, 3.3], [9, -34, 12], 3.6, 6, 'brass'); S.seg(fore, [-3, -9.6, 1.1], [4, -32, 8], 2.2, 5, 'dark'); box(fore, [9, -38, 13], [15, 9, 14], 'steel');
    const claw = [[-1, -10], [.15, 14], [1, -10]].map(([x, z], i) => { const f = S.g(fore, [9 + x * 6, -43, 13 + (i === 1 ? 5 : -1)]); S.seg(f, [0, 0, 0], [x * 9, -11, z * .3], 2.6, 5, 'light'); S.seg(f, [x * 9, -11, z * .3], [x * 6, -25, z * .5], 2, 5, 'steel'); return f; });
    // 八向罗盘弧轨
    for (const x of [-20, 20]) S.seg(r, [x, 66, -22], [x * 1.1, 98, -25], 3, 4, 'dark');
    const ring = S.g(r, [0, 14, -36]), at = (rad, deg, z) => { const [x, y] = V.polar(rad, deg); return [x, y, z]; };
    // 弧轨在滑块中心分段，每段两端都收在滑块里；齿避开滑块
    const arc = (from, to, n) => Array.from({ length: n }, (_, i) => [from + (to - from) * i / n, from + (to - from) * (i + 1) / n]);
    for (const [a, b] of [...arc(-32, 45, 5), ...arc(45, 112, 5), ...arc(112, 138.8, 2)]) { const q = []; for (const z of [-4, 4]) for (const [ra, d] of [[86, a], [98, a], [98, b], [86, b]]) q.push(at(ra, d, z)); S.hull(ring, q, 'steel'); }
    for (const m of [-21, -7.25, 6.5, 20.25, 34, 56, 71, 86, 101, 123.5, 135]) { const t = []; for (const z of [-3, 3]) for (const [ra, d] of [[98.2, m - 2.6], [104, m - 2.2], [104, m + 2.2], [98.2, m + 2.6]]) t.push(at(ra, d, z)); S.hull(ring, t, 'light'); }
    const slides = [122, 45, -22].map((d, i) => { const n = S.g(ring, [0, 0, 0], [0, 0, d], true); const b = box(n, [93, 0, 0], [20, 24, 15], 'dark'); return ['front', 'back'].map(f => b.decal(f, { polys: [R(0, -5, 9, 7), R(0, 5, 9, 7)], fill: red })); });
    // 地面八向刻度
    S.under(V.ngon(8, 118, 22.5).map(([x, z]) => [x, -112, z]), '#6b7a91', .8, .25, true);
    const ticks = Array.from({ length: 8 }, (_, i) => { const [a, b] = V.polar(104, 90 - i * 45), [c, d] = V.polar(116, 90 - i * 45); return S.under([[a, -112, b], [c, -112, d]], red, 2.4, .25); });
    return (t, a) => {
      const on = a >= 0, step = on ? T.clamp((a - .5) / .56, 0, 8) : 0, k = Math.min(8, Math.floor(step) + T.snap(T.clamp((step % 1) / .62)));
      ring.rot[2] = -45 * (step >= 8 ? 8 : k);
      const guard = on ? T.hold(a, 0, .5, 5.6, 6.6) : 0;
      sh.at[2] = 5 + 12 * guard; sh.at[0] = -74 + 8 * guard; sh.rot[1] = 14 * guard;
      arm.rot[0] = -20 * guard; fore.rot[0] = -26 * guard + Math.sin(t * 1.1) * 1; claw.forEach((f, i) => { f.rot[2] = [-1, 0, 1][i] * (14 * guard * (on ? 1 - .8 * T.pulse(a - .5, .56, .7) : 0)); });
      head.rot[1] = on ? 0 : 12 * (T.hold(t % 11.2, 4.2, 4.8, 6.6, 7) - T.hold(t % 11.2, 8.4, 9, 10.2, 10.6));
      const blink = !on && t % 5.6 > 5.45; eye.on = !blink; eye.mat = on ? 'glow' : 'sig';
      ticks.forEach((l, i) => (l.op = on && i === Math.floor(step) % 8 && step < 8 ? 1 : i === 0 ? .7 : .22));
      slides.forEach((f, i) => f.forEach(d => { d.op = on ? 1 : .62 + .38 * T.pulse(t - i * 1.4, 4.2, .33); d.fill = on && T.pulse(a - .5, .56, .5) > 0 ? u.h : red; }));
      chips.forEach((c, i) => (c.dx = on ? 2.4 * T.pulse(a - .5 - i * .1, .56 * 5, .2) : 0));
      engine.forEach(d => (d.op = .72 + .28 * Math.sin(t * 1.6)));
    };
  },
};
SGVI.MECHS['02'] = {
  view: { yaw: -26, pitch: 8 }, scale: 1.0, cy: -10, dur: 6.2, hold: 2.5,
  build(S, u, T) {
    const V = SGVI, { box, R, C } = S, cy = u.c, r = S.g(S.root, [0, 0, 0]);
    // 画框：四梁四角
    const topB = box(r, [0, 74, 0], [84, 13, 28]), bot = box(r, [0, -74, 0], [84, 13, 28]);
    for (const s of [-1, 1]) {
      const side = box(r, [s * 54.5, 0, 0], [13, 122, 28]);
      for (const f of ['front', 'back']) { side.decal(f, { polys: S.hazard(9, 22, 1, .2).concat(), fill: 'none' }); side.decal(f, { polys: [0, 1, 2].map(i => [[-4, 38 + i * 7], [4, 42 + i * 7], [4, 45 + i * 7], [-4, 41 + i * 7]]), fill: '#d98a1f' }); side.decal(f, { polys: [R(0, -40, 5, 16)], fill: '#1b1f28' }); }
      for (const q of [-1, 1]) S.prism(r, [[s * 42, q * 80.5], [s * 61, q * 61], [s * 48, q * 61], [s * 42, q * 67.5]], 'z', -14, 14, 'light');
    }
    for (const b of [topB, bot]) for (const f of ['front', 'back']) b.decal(f, { polys: [R(-26, 0, 12, 3), R(26, 0, 12, 3)], fill: '#1b1f28' });
    // 贯通玻璃：两面都能看穿；棋盘在动作时显影
    const pane = [[-42, -67.5], [42, -67.5], [48, -61], [48, 61], [42, 67.5], [-42, 67.5], [-48, 61], [-48, -61]];
    const glass = S.plane(r, pane.map(([x, y]) => [x, y, 0]), '#3b6f80', { op: .34, stroke: '#7b8fa6', sw: 1 });
    const board = S.plane(r, pane.map(([x, y]) => [x, y, .6]), '#14171d', { op: 0 }), ck = [];
    for (let y = 0; y < 10; y++) for (let x = 0; x < 7; x++) if ((x + y) % 2) ck.push({ y: 58.5 - y * 13, d: ['front', 'back'].map(f => board.decal(f, { polys: [R(-39 + x * 13, 58.5 - y * 13, 13, 13)], fill: '#9fb0c7', op: 0 })) });
    for (const f of ['front', 'back']) glass.decal(f, { polys: [[[-46, 20], [-6, 64], [6, 64], [-46, 8]], [[-46, 2], [10, 64], [14, 64], [-46, -3]]], fill: '#cfe3ee', op: .5 });
    // X 形支臂与独眼（前后各一半，玻璃夹在中间）
    let iris = [], ring = [];
    for (const z of [-1, 1]) {
      for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) S.seg(r, [x * 41, y * 60, z * 7], [x * 15, y * 21, z * 7], 4, 4, 'dark');
      S.cyl(r, [0, 0, z * 9], 'z', 25, 16, 8, 'steel'); const f = z > 0 ? 'front' : 'back', gear = S.g(r, [0, 0, z * 9]);
      for (const k of [0, 90, 180, 270]) { const [x, y] = V.polar(27.2, k); box(gear, [x, y, 0], k % 180 ? [15, 8, 13] : [8, 15, 13], 'light'); }
      const mid = S.cyl(r, [0, 0, z * 19.5], 'z', 18, 5, 12, 'dark');
      for (const [x, c] of [[-21, '#f0569a'], [21, '#4ade80']]) r.solids.find(s => s.verts.length === 16 && Math.sign(s.verts[0][2]) === z).decal(f, { polys: [C(x * z, 0, 1.8, 6)], fill: c });
      const lens = S.cyl(r, [0, 0, z * 23.5], 'z', 13.5, 3, 12, 'dark');
      lens.decal(f, { polys: [C(0, 0, 11.4, 16)], fill: '#0b0d11' });
      ring.push(lens.decal(f, { line: [C(0, 0, 9, 16)], close: true, stroke: cy, sw: 3 }));
      iris.push(lens.decal(f, { polys: [C(0, 0, 4.4, 8)], fill: cy })); lens.decal(f, { polys: [R(3.6, 4.2, 3, 3)], fill: '#fff' });
    }
    // 顶部快拆对接锁扣
    box(r, [0, 85, 0], [40, 9, 20], 'dark'); const lock = box(r, [0, 94, 0], [32, 9, 16], 'steel', { top: [.8, .9] });
    for (const f of ['front', 'back']) lock.decal(f, { polys: S.hazard(22, 5, 4), fill: '#f0a020' });
    const horns = [-1, 1].map(s => { const n = S.g(r, [s * 17, 90, 0]); S.tube(n, [[s * 1.8, 3, 0], [s * 15, 8, 0], [s * 17, 24, 0], [s * 5, 33, 0]], 5.4, 'steel', 4); return n; });
    // 底部推进口
    for (const s of [-1, 1]) box(r, [s * 30, -85, 0], [16, 9, 16], 'dark', { top: 1.3 });
    const jet = box(r, [0, -87, 0], [30, 14, 20], 'steel', { top: 1.2 }), jets = ['front', 'back'].map(f => jet.decal(f, { polys: [-7, 0, 7].map(x => R(x, 0, 3.4, 8)), fill: cy })); box(r, [0, -97, 0], [18, 6, 13], 'dark', { top: 1.3 });
    // 左：刮刀 / 激光臂
    S.cyl(r, [-67, 0, 0], 'x', 14, 12, 10, 'steel'); S.cyl(r, [-76, 0, 0], 'x', 10, 7, 10, 'dark');
    const arm = S.g(r, [-80, 0, 0]);
    S.tube(arm, [[-5.2, 6.8, .8], [-13, 17, 2], [-25.2, 2.1, 3.4]], 6.75, 'steel', 4);
    const blade = S.g(arm, [-31, -5, 4]);
    S.cyl(blade, [0, 0, 0], 'z', 9, 17, 10, 'light').decal('front', { polys: [C(0, 0, 4.4, 8)], fill: '#252a34' });
    box(blade, [6, -32, 0], [7, 44, 9], 'steel'); for (const [y, w, h, d] of [[-12, 11.5, 9, 11], [-40, 8, 8, 8]]) { box(blade, [w / 2 - 1, y, 0], [w, h, d], 'dark'); for (const z of [-1, 1]) box(blade, [-2.75, y, z * (d / 4 + .8)], [3.5, h, d / 2 - 1.6], 'dark'); } // 夹刃的钳口：刀片从两片中间穿过
    const edge = S.prism(blade, [[-12, -8], [-1, -14], [-1, -66], [-12, -84]], 'z', -1.6, 1.6, 'light'); for (const f of ['front', 'back']) edge.decal(f, { line: [[[-3, 10], [3, 16]], [[-3, -8], [3, -2]]], stroke: '#fff', sw: 1.2, op: .7 });
    const tip = S.ball(blade, [-11, -87, 0], 3.4, 'sig');
    // 右：两根细触手，逐节旋转
    S.cyl(r, [67, 0, 0], 'x', 14, 12, 10, 'steel'); S.cyl(r, [77, 0, 0], 'x', 9, 9, 10, 'dark');
    const tent = [[9, 7, [38, -22, -58, -52, 18], 1], [-1, -7, [14, -48, -58, 34, 10], .94]].map(([y, z, base, k]) => {
      let p = S.g(r, [82, y, z]); const chain = [];
      base.forEach((b, i) => { p.rot[2] = b; const len = [18, 20, 24, 20, 14][i] * k; S.seg(p, [0, 0, 0], [len, 0, 0], 2.5 - i * .15, 6, i % 2 ? 'steel' : 'dark'); chain.push({ n: p, b }); if (i) S.ball(p, [0, 0, 0], 3.2, i > 1 ? 'sig' : 'steel'); p = S.g(p, [len, 0, 0]); });
      const grip = [-1, 1].map(s => { const g = S.g(p, [0, 0, 0], [0, 0, s * 24]); S.seg(g, [0, 0, 0], [7, s * 3, 0], 1.3, 4, 'light'); S.seg(g, [7, s * 3, 0], [14, 0, 0], 1, 4, 'light'); return g; });
      return { chain, grip };
    });
    // 扫切光面
    const scan = S.plane(r, [[-50, -1.4, 17], [50, -1.4, 17], [50, 1.4, 17], [-50, 1.4, 17]], u.h, { op: 0 });
    const sheet = S.plane(r, [[-50, 0, -30], [50, 0, -30], [50, 0, 32], [-50, 0, 32]], cy, { op: 0 });
    const shade = [[V.ngon(20, 70), .28], [V.ngon(20, 52), .16]].map(([p, o]) => S.under(p.map(([x, z]) => [x, -116, z]), cy, 1, o, true));
    return (t, a) => {
      const on = a >= 0, bob = Math.sin((t * Math.PI) / 2.8) * 2.2; r.at[1] = bob; shade[0].op = .3 - bob * .03;
      const raise = on ? T.hold(a, 0, .7, 4.3, 5.4) : 0, cut = on ? T.ease(T.seg(a, .9, 2.5)) : 0, back = on ? T.ease(T.seg(a, 4.2, 5.4)) : 0, y = 66 - 132 * cut;
      arm.rot[2] = -20 * raise; arm.rot[1] = 34 * raise; blade.rot[2] = 34 * raise - 58 * raise * (on ? Math.sin(cut * Math.PI) : 0);
      scan.op = sheet.op = 0; if (on && cut > 0 && cut < 1) { scan.op = .95; sheet.op = .22; }
      scan.verts.forEach((v, i) => (v[1] = y + (i < 2 ? -1.4 : 1.4))); sheet.verts.forEach(v => (v[1] = y));
      const vis = on ? (cut > 0 ? 1 - back : 0) : 0; board.op = vis > 0 ? Math.max(.02, vis) : 0;
      ck.forEach(c => c.d.forEach(d => (d.op = y < c.y ? .75 : 0)));
      glass.op = .34 - .2 * vis * cut;
      iris.forEach(d => (d.op = on ? 1 : .62 + .38 * T.pulse(t, 2.8, .5))); ring.forEach(d => (d.stroke = on ? u.h : cy)); jets.forEach(d => (d.op = .7 + .3 * Math.sin(t * 2.2)));
      tip.mat = on ? 'glow' : 'sig';
      tent.forEach((k, j) => { k.chain.forEach((c, i) => (c.n.rot[2] = c.b + Math.sin(t * .9 + j * 1.7 - i * .7) * 2.4 + raise * [24, 20, 26, 12, 0][i] * (j ? .8 : 1))); k.grip.forEach((g, i) => (g.rot[2] = (i ? 1 : -1) * (24 - 18 * (on ? T.pulse(a - 2.4 - j * .3, 1.2, .6) * raise : 0)))); });
      horns.forEach((h, i) => (h.rot[2] = (i ? 1 : -1) * -10 * (on ? T.hold(a, 2.6, 3.1, 3.7, 4.2) : 0)));
    };
  },
};
SGVI.MECHS['03'] = {
  view: { yaw: 32, pitch: 14 }, scale: 1.04, cy: 2, dur: 6.6, hold: 2.2,
  build(S, u, T) {
    const V = SGVI, { box, R, C } = S, r = S.g(S.root, [0, 0, 0]), g = u.c;
    // 履带：侧面轮廓前低后高，履带节沿轮廓走
    const prof = [[74, -94], [92, -80], [84, -62], [-66, -30], [-88, -34], [-96, -54], [-78, -94]], lens = prof.map((p, i) => { const q = prof[(i + 1) % prof.length]; return Math.hypot(q[0] - p[0], q[1] - p[1]); }), total = lens.reduce((a, b) => a + b);
    const wheels = [], links = [];
    for (const s of [-1, 1]) {
      const x0 = s * 46, x1 = s * 76, tr = S.prism(r, prof, 'x', Math.min(x0, x1), Math.max(x0, x1), 'dark'), side = s < 0 ? 'left' : 'right';
      const inner = tr.uv(side, [x1, -62, 0]);
      tr.decal(side, { polys: [prof.map(([z, y]) => { const c = [-4, -66], k = .9; return tr.uv(side, [x1, c[1] + (y - c[1]) * k, c[0] + (z - c[0]) * k]); })], fill: '#0f1218' });
      const wheel = (z, y, rad, sp) => { const c = tr.uv(side, [x1, y, z]); if (sp) tr.decal(side, { polys: [V.gear(rad, rad + 3.4, 12, ...c)], fill: '#66748b', stroke: '#0b0d11', sw: 1.2, c }); else tr.decal(side, { polys: [C(...c, rad, 12)], fill: '#4a5568', stroke: '#0b0d11', sw: 1.2 }); tr.decal(side, { polys: [C(...c, rad * .62, 10)], fill: '#2a313d' }); const w = tr.decal(side, { polys: V.ngon(4, rad * .42, 0, ...c).map(p => C(...p, 1.5, 6)).concat([C(...c, 2.6, 8)]), fill: '#9fb0c7', c }); w.dir = s; if (sp) { const d = tr.face(side).decals.at(-3); d.dir = s; wheels.push(d); } wheels.push(w); };
      [70, 41, 12, -17, -46].forEach(z => wheel(z, -78, 12)); wheel(-73, -53, 14, true);
      for (let i = 0; i < 46; i++) links.push({ s, x0, x1, i, tr, d: null });
      prof.forEach((p, i) => { const q = prof[(i + 1) % prof.length], n = [0, q[0] - p[0], -(q[1] - p[1])], dir = [0, -(q[0] - p[0]), 0]; const nn = [0, -(q[0] - p[0]) * -1, (q[1] - p[1]) * -1]; const cz = -4, cy = -66, mz = (p[0] + q[0]) / 2 - cz, my = (p[1] + q[1]) / 2 - cy, sg = Math.sign(nn[1] * my + nn[2] * mz) || 1, dd = [0, nn[1] * sg, nn[2] * sg];
        const d = tr.decal(dd, { line: [[[0, 0], [0, 0]]], stroke: '#5b677d', sw: 2.2 }); links.push({ belt: true, d, dd, p, q, i, tr, x0, x1 }); });
    }
    const belts = links.filter(l => l.belt), starts = lens.map((_, i) => lens.slice(0, i).reduce((a, b) => a + b, 0));
    const roll = o => belts.forEach(b => { const out = [], L = lens[b.i], st = starts[b.i], pitch = total / 44; let k = Math.ceil((st - o) / pitch) * pitch + o; for (; k < st + L; k += pitch) { const f = (k - st) / L, y = b.p[1] + (b.q[1] - b.p[1]) * f, z = b.p[0] + (b.q[0] - b.p[0]) * f; out.push([b.tr.uv(b.dd, [b.x0, y, z]), b.tr.uv(b.dd, [b.x1, y, z])]); } b.d.line = out.length ? out : [[[0, 0], [0, 0]]]; });
    // 车体
    const body = S.g(r, [0, 0, 0]);
    // 两条履带之间的窄底盘，顶面贴着车体斜腹
    S.prism(body, [[73, -75], [73, -41.46], [-77, -25.39], [-77, -75]], 'x', -45.5, 45.5, 'dark'); box(body, [0, -62, 80], [70, 18, 14], 'steel').decal('front', { polys: S.hazard(34, 9, 4), fill: '#8a94a5' });
    for (const x of [-26, 26]) box(body, [x, -62, 89], [5, 11, 4], 'light');
    // 底腹沿履带后斜边抬高，任何时候都在履带上方（动作下压 1.6 也留得出空）
    const hull = S.prism(body, [[78, -42], [72, 2], [20, 10], [-86, 18], [-90, -24]], 'x', -58, 58, 'steel');
    // 车头：四格段落模块、三根 Bypass 拨杆、QA 示波屏
    const slots = [13, 4, -5, -14].map(y => { hull.decal('front', { polys: [R(-32, y, 40, 7)], fill: '#10131a', stroke: '#66748b', sw: .8 }); return hull.decal('front', { polys: [R(-46, y, 6, 3.4)], fill: g }); });
    hull.decal('front', { polys: [R(20, 9, 48, 19)], fill: '#262d39' }); hull.decal('front', { polys: [R(20, -11, 48, 17)], fill: '#0a1a10', stroke: '#66748b', sw: 1 });
    const vu = [8, 32].map(x => { hull.decal('front', { line: [Array.from({ length: 7 }, (_, i) => V.polar(9, 30 + i * 20, x, -16))], stroke: g, sw: 2 }); return hull.decal('front', { line: [[x, -16], [x, -7]], stroke: u.h, sw: 1.4, c: [x, -16] }); });
    const levers = [8, 20, 32].map(x => { const n = S.g(body, [x, -10, 75], [30, 0, 0]); S.seg(n, [0, 0, 0], [0, 0, 9], 1.6, 5, 'light'); S.ball(n, [0, 0, 11], 2.8, 'light'); return n; });
    for (const s of [-1, 1]) { box(body, [s * 63, -26, 66], [12, 10, 12], 'steel').decal('front', { polys: [R(0, 0, 8, 6)], fill: '#fdf3cf' }); hull.decal(s < 0 ? 'left' : 'right', { polys: S.hazard(34, 12, 3).map(p => p.map(([a, b]) => [a + s * 34, b + 6])), fill: '#7e8899' }); hull.decal(s < 0 ? 'left' : 'right', { line: [-5, 0, 5].map(d => [[s * -20 - 12, d], [s * -20 + 12, d]]), stroke: '#14171d', sw: 2 }); }
    // 车尾：电平条、XLR、D-Sub、网口
    hull.decal('back', { polys: [R(12, 13, 76, 8)], fill: '#10131a' }); const rear = Array.from({ length: 14 }, (_, i) => hull.decal('back', { polys: [R(-22 + i * 5.2, 13, 3.6, 5)], fill: i > 11 ? '#ef6a3a' : i > 8 ? '#f0b83a' : g }));
    hull.decal('back', { polys: [R(12, -5, 76, 20)], fill: '#262d39' }); hull.decal('back', { polys: [C(-14, -5, 8, 12)], fill: '#0b0d11', stroke: '#9fb0c7', sw: 1.4 }); hull.decal('back', { polys: [C(-17, -3, 1.4, 6), C(-11, -3, 1.4, 6), C(-14, -8, 1.4, 6)], fill: '#e2ac52' });
    hull.decal('back', { polys: [[[1, -1], [23, -1], [20, -9], [4, -9]]], fill: '#0b0d11', stroke: '#9fb0c7', sw: 1.2 }); hull.decal('back', { polys: [R(38, -5, 14, 12)], fill: '#0b0d11', stroke: '#9fb0c7', sw: 1.2 });
    hull.decal('back', { line: [-10, -4, 2, 8, 14].map(y => [[-50, y], [-32, y]]), stroke: '#14171d', sw: 2.4 });
    box(body, [0, 21, -46], [112, 14, 66], 'steel', { top: [.94, .9] }); box(body, [0, 30.2, -31], [40, 6.4, 30], 'dark');
    // 双开盘与锁定卡销
    const rack = S.g(body, [0, 64, -36], [-13, 0, 0], true);
    const reels = [-34, 34].map((x, k) => {
      const disc = S.cyl(rack, [x, 0, 0], 'z', 33, 7, 18, 'light');
      const spin = ['front', 'back'].flatMap(f => { const sg = f === 'front' ? 1 : -1; return [disc.decal(f, { polys: Array.from({ length: 5 }, (_, i) => [[12, -20], [27, -23], [28.5, 0], [27, 23], [12, 20]].map(([q, a]) => V.polar(q, i * 72 + a))), fill: '#1d1714' }), disc.decal(f, { line: Array.from({ length: 5 }, (_, i) => [-18, 0, 18].map(a => V.polar(20, i * 72 + a))), stroke: '#4a3a30', sw: 1.6 })].map(d => (d.dir = sg, d)); });
      const edge = disc.decal('front', { line: [C(0, 0, 31, 18)], close: true, stroke: g, sw: 1.6 });
      const hub = S.cyl(rack, [x, 0, 6.5], 'z', 8, 6, 8, 'steel').decal('front', { polys: V.ngon(3, 4, 0).map(p => C(...p, 1.3, 6)), fill: '#0b0d11' }); hub.dir = 1; S.cyl(rack, [x, 0, -6.5], 'z', 9, 6, 8, 'dark');
      return { spin: [...spin, hub], edge };
    });
    const bar = box(rack, [0, 0, 12], [60, 6, 3], 'steel'); box(rack, [0, -20, 6], [8, 32, 6], 'dark'); const lock = box(rack, [0, 0, 16.25], [19, 19, 5.5], 'steel');
    const lk = [lock.decal('front', { polys: [R(0, -2, 9, 7)], fill: g }), lock.decal('front', { line: [[-3, 1], [-3, 5], [3, 5], [3, 1]], stroke: g, sw: 1.8 })];
    // 防滚架与熏黑玻璃
    const dome = [[-72, 28], [-70, 66], [-50, 96], [-20, 106], [20, 106], [50, 96], [70, 66], [72, 28]]; S.tube(body, dome.map(([x, y]) => [x, y, -58]), 3.4, 'steel', 4);
    for (const s of [-1, 1]) { S.tube(body, [[s * 20, 105.8, -55.5], [s * 21, 105, -33], [s * 40, 32, 22]], 2.4, 'steel', 4); S.seg(body, [s * 70, 60, -58], [s * 68, 24, -12], 2.4, 4, 'steel'); }
    // 斜撑和玻璃从开盘上方绕过去，不穿盘
    S.plane(body, [[-21, 105, -33], [21, 105, -33], [20, 106, -56], [-20, 106, -56]], '#48707c', { op: .2, stroke: '#7b8fa6' });
    const pane = S.plane(body, [[-38, 32, 24], [38, 32, 24], [21, 105, -33], [-21, 105, -33]], '#48707c', { op: .2, stroke: '#7b8fa6' }); pane.decal('front', { polys: [[[-26, -10], [-8, 40], [-2, 40], [-20, -10]]], fill: '#dbeafe', op: .5 });
    // 方口号角炮塔与天线
    S.cyl(body, [56, 14, 42], 'y', 15, 12, 8, 'dark', { r2: 11 }); const horn = S.g(body, [56, 36, 42]);
    box(horn, [0, 0, -14], [22, 22, 20], 'steel').decal('back', { line: [-6, -2, 2, 6].map(x => [[x, -7], [x, 7]]), stroke: '#14171d', sw: 2 });
    const cone = S.hull(horn, [[-10, -10, -4], [10, -10, -4], [10, 10, -4], [-10, 10, -4], [-21, -18, 24], [21, -18, 24], [21, 18, 24], [-21, 18, 24]], 'light'); cone.decal('front', { polys: [R(0, 0, 36, 30)], fill: '#14171d' }); cone.decal('front', { line: [-9, -4.5, 0, 4.5, 9].map(y => [[-12, y], [12, y]]), stroke: '#3d4757', sw: 2 }); const mouth = cone.decal('front', { polys: [R(0, -14, 24, 2)], fill: g });
    S.seg(body, [58, 48, 26], [58, 104, 26], 1.1, 4, 'light'); const bulb = box(body, [58, 107, 26], [5, 7, 5], 'sig');
    const waves = [0, 1, 2].map(() => S.line(body, [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]], g, 2, { close: true, op: 0 }));
    S.under(V.ngon(4, 158, 45).map(([x, z]) => [x * .9, -95, z]), '#6b7a91', .8, .25, true);
    return (t, a) => {
      const on = a >= 0, run = on ? T.ease(T.seg(a, .3, 1.2)) * (1 - T.ease(T.seg(a, 5.2, 6.4))) : 0, ang = T.tick(t) * 36 + (on ? 360 * T.ease(T.seg(a, .3, 6.4)) : 0);
      reels.forEach(q => { q.spin.forEach(d => (d.rot = -ang * d.dir)); q.edge.op = on ? .5 + .5 * run : .55 + .25 * T.pulse(t, 1.4, .4); });
      const open = on && a > .25 && a < 5.8; lk[1].dy = open ? 2.6 : 0; lk[1].dx = open ? 2 : 0; lk.forEach(d => { const c = open ? u.h : g; if (d.fill) d.fill = c; else d.stroke = c; });
      const beat = on ? T.pulse(a - 1.2, .7, .6) * run : 0; body.at[1] = on ? -beat * 1.6 : 0; horn.at[2] = 42 - beat * 4; horn.rot[1] = on ? 0 : 6 * (T.hold(t % 14, 7, 7.7, 9.8, 10.5)); mouth.op = on ? .5 + .5 * beat : .6;
      vu.forEach((d, i) => (d.rot = 42 - (on ? 74 * Math.abs(Math.sin(a * 5 + i)) * run : 16 * T.pulse(t - i * .7, 2.8, .5))));
      levers.forEach((l, i) => (l.rot[0] = 30 - 60 * (on ? T.hold(a, .1 + i * .15, .4 + i * .15, 5.2 + i * .12, 5.6 + i * .12) : 0)));
      rear.forEach((d, i) => (d.op = i < (on ? 5 + 9 * run * Math.abs(Math.sin(a * 5)) : 4 + Math.floor(3 * T.pulse(t, 2.8, .6))) ? 1 : .18)); slots.forEach((d, i) => (d.op = on ? (Math.floor(a / .7) % 4 === i ? 1 : .4) : i === 0 ? 1 : .45));
      waves.forEach((w, i) => { const p = on && run > .5 ? ((a - 1.2) / 1.4 + i / 3) % 1 : -1; w.op = p < 0 ? 0 : (1 - p) * .9; const k = 20 + p * 22, z = 68 + p * 60; [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([x, y], j) => (w.verts[j] = [56 + x * k, 36 + y * k * .85, z])); });
      bulb.mat = on || t % 2.8 < .3 ? 'glow' : 'sig';
      const o = on ? 60 * T.ease(T.seg(a, .3, 2.6)) - 60 * T.ease(T.seg(a, 3.4, 5.8)) : 0; r.at[2] = o * .16; roll(-o); wheels.forEach(w => (w.rot = -w.dir * o * 4.4));
    };
  },
};
SGVI.MECHS['04'] = {
  view: { yaw: -26, pitch: 14 }, scale: 1.14, cy: 0, dur: 6.8, hold: 3,
  build(S, u, T) {
    const V = SGVI, { box, R, C } = S, vi = u.c, hi = u.h;
    // 双轨与锁轨夹钳固定在地上，机体在轨上走
    for (const s of [-1, 1]) {
      box(S.root, [s * 46, -101, 0], [9, 5, 144], 'light');
      for (const e of [-1, 1]) box(S.root, [s * 46, -98, e * 72], [34, 15, 22], 'steel', { top: [.8, .74] }).decal(e > 0 ? 'front' : 'back', { polys: S.hazard(17, 6, 3), fill: vi });
    }
    const car = S.g(S.root, [0, 0, 0]);
    for (const s of [-1, 1]) for (const e of [-1, 1]) { box(car, [s * 46, -91, e * 28], [20, 14, 14], 'dark'); }
    const base = box(car, [0, -74, 0], [146, 20, 88]); for (const f of ['front', 'back']) { base.decal(f, { polys: [R(0, 0, 50, 9)], fill: '#14171d' }); base.decal(f, { line: [-2.4, 0, 2.4].map(y => [[-21, y], [21, y]]), stroke: '#434c5e', sw: 1.2 }); base.decal(f, { polys: [R(-50, 0, 13, 3.4), R(50, 0, 13, 3.4)], fill: vi }); }
    // 阶梯操控台
    const desk = S.prism(car, [[46, -64], [46, -54], [12, -14], [-42, -14], [-42, -64]], 'x', -76, 76, 'steel'), slope = [0, .8, .9];
    desk.decal(slope, { polys: [R(0, 0, 138, 43)], fill: '#1b1f28', stroke: '#66748b', sw: .8 });
    desk.decal(slope, { polys: [R(-17, 0, 1, 39), R(24, 0, 1, 39)], fill: '#434c5e' });
    const fx = Array.from({ length: 6 }, (_, i) => -61 + i * 7.6);
    desk.decal(slope, { polys: fx.map(x => R(x, -2, 1.6, 28)), fill: '#0b0d11' }); desk.decal(slope, { polys: fx.map(x => R(x, 17, 5, 2.6)), fill: vi });
    const fader = fx.map((x, i) => desk.decal(slope, { polys: [R(x, [-7, 3, -5, -1, 4, -2][i], 5, 4.6)], fill: '#c3cfdf', stroke: '#0b0d11', sw: .6 }));
    const keys = Array.from({ length: 12 }, (_, i) => desk.decal(slope, { polys: [R(-9 + (i % 4) * 8.4, 12 - Math.floor(i / 4) * 11, 6.2, 7.4)], fill: vi }));
    desk.decal(slope, { polys: [C(46, 0, 18, 16)], fill: '#0f1218' }); const jog = desk.decal(slope, { polys: [V.gear(13, 16.4, 12, 46, 0)], fill: '#8494ad', stroke: '#0b0d11', c: [46, 0] }), knob = desk.decal(slope, { polys: [C(46, 0, 9, 12)], fill: '#c3cfdf', stroke: '#434c5e' }), dot = desk.decal(slope, { polys: [R(46, 6, 2.4, 3.4)], fill: vi, c: [46, 0] }); void knob;
    // 两侧硬折面立柱
    const lamps = [];
    for (const s of [-1, 1]) {
      S.prism(car, [[s * 58, -14], [s * 78, -14], [s * 78, 40], [s * 70.1, 49], [s * 58, 49]], 'z', -38, 8, 'steel'); S.prism(car, [[s * 61, 49], [s * 70.1, 49], [s * 64, 56], [s * 61, 56]], 'z', -38, 8, 'steel');
      const p = box(car, [s * 68, 12, 11], [13, 42, 6], 'dark'); p.decal('front', { polys: [R(0, 0, 8, 36)], fill: '#0f1218' }); lamps.push(p.decal('front', { polys: [R(0, 0, 3.4, 28)], fill: hi }));
      box(car, [s * 68, 13, -41], [14, 44, 5], 'light', { top: .92 });
    }
    // 全息舱：背墙、地台、网格
    const wall = box(car, [0, 18, -34], [116, 64, 9], 'dark'); wall.decal('front', { polys: [R(0, 0, 114, 62)], fill: '#150f20' });
    const floor = box(car, [0, -11, -8], [112, 5, 40], 'dark'); const grid = floor.decal('top', { line: [...Array.from({ length: 9 }, (_, i) => [[-50 + i * 12.5, -18], [-50 + i * 12.5, 18]]), ...[-18, -9, 0, 9, 18].map(v => [[-50, v], [50, v]])], stroke: vi, sw: .8, op: .5 });
    const FR = [-1, 1].map(s => { const p = S.plane(car, [[s * 53, -5, 8], [s * 33, -5, -12], [s * 33, 40, -12], [s * 53, 40, 8]], vi, { op: .3, stroke: hi, sw: 1.6 }); return p; });
    // 全息骨骼：关节角插值出中间帧；首帧站姿 → 尾帧跑姿
    const KEY = [{ b: 4, hd: 2, a1: -14, a2: -20, b1: 16, b2: 6, l1: 14, l2: -4, r1: -14, r2: -22 }, { b: 20, hd: 14, a1: -58, a2: 34, b1: 50, b2: 108, l1: 62, l2: -34, r1: -42, r2: -98 }];
    const bones = z => { const seg = Array.from({ length: 6 }, () => S.line(car, [[0, 0, z], [0, 0, z], [0, 0, z]], hi, 2.4)); const head = S.plane(car, C(0, 0, 3.6, 8).map(([x, y]) => [x, y, z]), hi, { stroke: '#fff', sw: .6 }); return { seg, head, z }; };
    const D = Math.PI / 180, dir = (p, a, l) => [p[0] + Math.sin(a * D) * l, p[1] - Math.cos(a * D) * l];
    const figure = (B, x, k, ph, op, zz = B.z) => {
      const P = {}; for (const n in KEY[0]) P[n] = KEY[0][n] + (KEY[1][n] - KEY[0][n]) * k;
      if (ph !== null) { const s = Math.sin(ph), c = Math.cos(ph); Object.assign(P, { b: 16, hd: 10, l1: 50 * s + 8, l2: 50 * s + 8 - 34 - 34 * c, r1: -50 * s + 8, r2: -50 * s + 8 - 34 + 34 * c, a1: -46 * s, a2: -46 * s + 62, b1: 46 * s, b2: 46 * s + 62 }); }
      const drop = ph !== null ? Math.abs(Math.cos(ph)) * 1.4 : 0, hip = [x, 15 + drop], nk = dir(hip, 180 - P.b, 14), sh = dir(hip, 180 - P.b, 12.4), z = zz;
      const set = (i, pts) => { B.seg[i].verts = pts.map(q => [q[0], q[1], z]); B.seg[i].op = op; };
      set(0, [hip, nk]); [['l1', 'l2', hip, 9.4], ['r1', 'r2', hip, 9.4], ['a1', 'a2', sh, 7], ['b1', 'b2', sh, 7]].forEach(([p, q, o, l], i) => { const m = dir(o, P[p], l); set(i + 1, [o, m, dir(m, P[q], l)]); }); B.seg[5].op = 0;
      const h = dir(nk, 180 - P.hd, 4.4); B.head.verts = C(h[0], h[1], 3.6, 8).map(([a, b]) => [a, b, z]); B.head.op = op;
    };
    const stA = bones(-3), stB = bones(-3), run = bones(-2);
    const line = S.line(car, [[-46, -4, 12], [46, -4, 12]], vi, 2.4), head = S.plane(car, [[-2, -8, 12.4], [2, -8, 12.4], [2, 0, 12.4], [-2, 0, 12.4]], hi, {});
    // 上部：定妆卡、六格序列帧、同步齿轮；遮光玻璃檐
    const brow = box(car, [0, 60, -12], [122, 22, 56], 'steel'); brow.decal('front', { polys: [R(10, 0, 62, 15)], fill: '#150f20', stroke: '#66748b', sw: .8 });
    const RUN = ['..##.', '..##.', '.##..', '#.##.', '.#..#', '#....'], cells = Array.from({ length: 6 }, (_, i) => { brow.decal('front', { line: [R(-16 + i * 10.3, 0, 9, 12)], close: true, stroke: vi, sw: .8, op: .7 }); return brow.decal('front', { polys: S.grid(RUN, '#', 1.4, -16 + i * 10.3, 0), fill: vi }); });
    const g1 = brow.decal('front', { polys: [V.gear(5.4, 7.6, 8, 49, 0)], fill: '#8494ad', stroke: '#0b0d11', c: [49, 0] }), g2 = brow.decal('front', { polys: [V.gear(2.6, 4.2, 8, 58, -4)], fill: vi, stroke: '#0b0d11', c: [58, -4] });
    const card = box(car, [-43, 61, 18.6], [19, 23, 4], 'dark'); card.decal('front', { polys: [R(0, 0, 16, 20)], fill: '#2b1740', stroke: hi, sw: 1.2 }); card.decal('front', { polys: S.grid(['.##.', '.##.', '####', '####', '####', '.##.'], '#', 2.8), fill: vi });
    for (const f of ['back']) for (const [s, y] of [[brow, 0], [wall, 8], [desk, 6]]) { s.decal(f, { polys: [R(0, y, 62, 15)], fill: '#14171d' }); s.decal(f, { line: [-5, -1.7, 1.7, 5].map(d => [[-28, y + d], [28, y + d]]), stroke: '#4a5568', sw: 1.6 }); s.decal(f, { polys: [R(-46, y, 10, 2.6), R(46, y, 10, 2.6)], fill: vi }); }
    const eave = box(car, [0, 80, -12], [126, 15, 60], 'steel', { top: [.92, .84] }); eave.decal('front', { polys: [[[-56, -5], [56, -5], [52, 5], [-52, 5]]], fill: '#101a24', stroke: '#434c5e', sw: .8 }); eave.decal('front', { polys: [-40, -16, 16, 40].map(x => [[x - 6, -5], [x - 1, -5], [x + 7, 5], [x + 2, 5]]), fill: '#5d7288', op: .7 });
    const cans = [-1, 1].map(s => { const c = box(car, [s * 40, 99, -12], [23, 21, 22], 'steel', { top: .9 }); return ['front', 'back'].map(f => { c.decal(f, { polys: [R(0, -1, 17, 14)], fill: '#1a1026' }); return c.decal(f, { polys: [-6, -3, 0, 3, 6].map(x => R(x, -1, 1.7, 12)), fill: hi }); }); });
    // 背侧脐带缆
    for (const s of [-1, 1]) { S.tube(car, [[s * 52, 44, -42], [s * 60, 18, -50], [s * 55.4, 6, -50], [s * 50, -8, -50], [s * 50, -44, -46]], 3.6, 'dark'); box(car, [s * 56, 6, -51], [10, 4, 9], 'light'); }
    S.under(V.ngon(4, 164, 45).map(([x, z]) => [x * .86, -104, z]), '#6b7a91', .8, .25, true);
    return (t, a) => {
      const on = a >= 0, p = on ? T.seg(a, .9, 4.3) : 0, adv = on ? T.ease(p) : 0, back = on ? T.ease(T.seg(a, 5.4, 6.7)) : 0;
      // 三段推进：每段先冲过头再卡住，机体也跟着在轨上走
      const stage = on ? T.clamp((a - .9) / 1.15, 0, 3) : 0, rail = Math.min(3, Math.floor(stage) + T.snap(T.clamp((stage % 1) / .55))) / 3; car.at[2] = 24 * (stage >= 3 ? 1 : rail) * (1 - back);
      const x = -40 + 80 * adv, lit = on && a > .6;
      figure(stA, -43, 0, null, .95 - .5 * (lit ? 1 : 0), -3); figure(stB, 43, 1, null, on && p >= 1 ? 1 : .45, -3);
      // 待机：中间帧停在半路，每 1.4 秒换一格姿势
      if (on) figure(run, x, 0, p >= 1 ? null : a * 9, p >= 1 ? 0 : 1); else figure(run, 0, .35 + .25 * (Math.floor(t / 1.4) % 3), null, 1);
      const hx = on ? -44 + 88 * adv * (1 - back) : 0; head.verts = [[hx - 2, -8, 12.4], [hx + 2, -8, 12.4], [hx + 2, 0, 12.4], [hx - 2, 0, 12.4]]; head.flat = on ? '#ffffff' : hi; line.op = .9;
      FR[0].op = .3 + (on ? .3 * T.pulse(a - .5, 7, .12) : 0); FR[1].op = .3 + (on && a > 4.2 ? .45 * (1 - T.seg(a, 4.2, 5.4)) : 0);
      grid.op = on ? .8 : .45; jog.rot = dot.rot = on ? -360 * adv * (1 - back) : -T.tick(t) * 30; g1.rot = T.tick(t) * 45 + (on ? 360 * adv : 0); g2.rot = -g1.rot + 22;
      fader.forEach((d, i) => (d.dy = on ? [9, -8, 10, 5, -9, 7][i] * T.hold(a, .2 + i * .1, .7 + i * .1, 5.2, 5.9) : 0));
      keys.forEach((d, i) => { const h = on ? Math.floor(a * 5) % 12 === i || Math.floor(a * 5 + 5) % 12 === i : Math.floor(t / 1.4) % 12 === i; d.fill = h ? hi : vi; d.op = h ? 1 : .62; });
      cells.forEach((d, i) => (d.op = on ? (Math.floor(adv * 5.99) === i ? 1 : .35) : Math.floor(t / 1.4) % 6 === i ? 1 : .5)); cells.forEach((d, i) => (d.fill = d.op === 1 ? hi : vi));
      lamps.forEach(d => (d.op = on ? 1 : .7 + .3 * Math.sin(t * 1.4))); cans.forEach((c, i) => c.forEach(d => (d.op = on && a > 4.2 ? .5 + .5 * Math.abs(Math.sin(a * 5 + i * 1.5)) : .66 + .2 * Math.sin(t * 1.4 + i))));
    };
  },
};
SGVI.MECHS['05'] = {
  view: { yaw: -38, pitch: 17 }, scale: 1.08, cy: 4, dur: 7.4, hold: 3.4,
  build(S, u, T) {
    const V = SGVI, { box, R, C } = S, b = u.c, r = S.g(S.root, [0, 34, 0]);
    const ring = (z, k = 1, dy = 0) => [[-20, -23], [20, -23], [30, -4], [19, 17], [-19, 17], [-30, -4]].map(([x, y]) => [x * k, y * k + dy, z]);
    // 机身三段：尖鼻、舱身、收束尾梁
    const nose = S.hull(r, [[0, -15, 98], ...ring(24)]), mid = S.hull(r, [...ring(23.9), ...ring(-40, .9)]); S.hull(r, [...ring(-40.1, .84), ...ring(-94, .28, 10)]);
    for (const s of [-1, 1]) {
      const top = [s * .5, .7, .35], low = s < 0 ? [-1, -.1, .4] : [1, -.1, .4];
      nose.decal(top, { polys: [0, 1].map(i => [[s * (-3 + i * 5) - 1.4, -14], [s * (-3 + i * 5) + 1.4, -14], [s * (0 + i * 5) + 1.4, 12], [s * (0 + i * 5) - 1.4, 12]]), fill: b });
      nose.decal([s, -.55, .4], { polys: [R(s * 5, 2, 13, 2)], fill: b });
      const f = s < 0 ? 'left' : 'right', up = [s, .5, 0], dn = [s, -.5, 0];
      mid.decal(up, { line: [-5, 0, 5].map(y => [[-22, y], [2, y + 1]]), stroke: '#0f1218', sw: 2.4 }); mid.decal(up, { polys: [0, 1].map(i => [[12 + i * 6, -8], [15 + i * 6, -8], [19 + i * 6, 8], [16 + i * 6, 8]]), fill: b });
      mid.decal(dn, { line: [-3, 1.5].map(y => [[-24, y], [-4, y]]), stroke: b, sw: 1.2, op: .8 }); mid.decal(dn, { polys: [V.chamfer(6, -6, 20, 6, 2)], fill: '#4a5568', stroke: '#0b0d11', sw: 1 }); void f;
    }
    // 座舱与钴蓝目镜
    // 座舱跨在两段机身的折线上，也在同一处分成两段，各自贴着下面那段
    S.hull(r, [[-9, 7, 52], [9, 7, 52], [-19, 17.1, 24], [19, 17.1, 24], [-8, 23, 36], [8, 23, 36], [-10.4, 26.6, 24], [10.4, 26.6, 24]]);
    S.hull(r, [[-19, 17.1, 23.9], [19, 17.1, 23.9], [-17, 16.4, -4], [17, 16.4, -4], [-10.4, 26.6, 23.9], [10.4, 26.6, 23.9], [-12, 29, 16], [12, 29, 16], [-11, 27, -4], [11, 27, -4]]);
    const visor = S.hull(r, [[-10, 11.6, 50], [10, 11.6, 50], [-9.4, 16.6, 46], [9.4, 16.6, 46], [-9, 11.6, 47.5], [9, 11.6, 47.5], [-9, 16.6, 42.5], [9, 16.6, 42.5]], 'sig');
    S.tube(r, [[-6, 26, 2], [-5, 34, 2], [5, 34, 2], [6, 26, 2]], 2, 'light', 4);
    // 机背三枚引擎核心筒、四格微槽
    const cores = [-13, -27, -41].map(z => { S.cyl(r, [0, 21, z], 'y', 8, 10, 8, 'steel'); const c = S.cyl(r, [0, 29.4, z], 'y', 8.4, 6, 8, 'sig'); S.cyl(r, [0, 36.4, z], 'y', 7.6, 7, 8, 'steel', { r2: 5.6 }); box(r, [0, 41.4, z], [8, 3, 3], 'light'); return c; });
    const slots = [-54, -62, -70, -78].map(z => { box(r, [0, 21, z], [9, 13, 5], 'dark'); return box(r, [0, 29, z], [9, 3, 5], 'sig'); });
    // V 尾
    for (const s of [-1, 1]) { const w = S.hull(r, [[s * 5, 14.9, -66], [s * 8, 14.9, -66], [s * 5, 14.9, -92], [s * 8, 14.9, -92], [s * 29, 66, -98], [s * 31, 65, -98], [s * 29, 66, -112], [s * 31, 65, -112]]); for (const d of [[s, -.4, 0], [-s, .4, 0]]) w.decal(d, { polys: [0, 1].map(i => { const k = d[0] > 0 ? 1 : -1; return [[k * 10, 13 - i * 6], [k * 17, 13 - i * 6], [k * 16, 10 - i * 6], [k * 9, 10 - i * 6]]; }), fill: b }); }
    // 翼吊架、倾转齿轮、涵道舱
    const pods = [-1, 1].map(s => {
      S.seg(r, [s * 24, .8, -12], [s * 45.7, 5, -12], 6, 4, 'steel');
      S.cyl(r, [s * 57, 6, -12], 'z', 11, 13, 10, 'steel', { off: 0 }); const g = S.cyl(r, [s * 57, 6, -4], 'z', 7.6, 3, 10, 'light').decal('front', { polys: [V.gear(3.4, 5.4, 8)], fill: '#252a34' }); S.cyl(r, [s * 57, 6, -20], 'z', 7.6, 3, 10, 'light');
      S.seg(r, [s * 67.5, 6, -12], [s * 75.6, 6, -12], 5, 4, 'dark');
      const p = S.g(r, [s * 95, 6, -12]);
      const can = S.cyl(p, [0, 8, 0], 'y', 20, 26, 12, 'steel'); S.cyl(p, [0, 23, 0], 'y', 20, 4.4, 12, 'light', { r2: 13 }); S.tube(p, [[-6, 25, 0], [-5, 32, 0], [5, 32, 0], [6, 25, 0]], 1.8, 'light', 4);
      S.cyl(p, [0, -7.6, 0], 'y', 16, 5, 12, 'dark'); const duct = S.cyl(p, [0, -16, 0], 'y', 21.5, 11.6, 12, 'light');
      duct.decal('bottom', { polys: [C(0, 0, 18, 16)], fill: '#0b1730' }); const fan = duct.decal('bottom', { polys: Array.from({ length: 8 }, (_, i) => [V.polar(4, i * 45), V.polar(17, i * 45 - 13), V.polar(17, i * 45 + 13)]), fill: b }); duct.decal('bottom', { polys: [C(0, 0, 4.6, 8)], fill: '#434c5e' });
      for (const d of ['front', 'back']) for (const k of [-.5, .5]) can.decal([k, 0, d === 'front' ? 1 : -1], { line: [-7, -2, 3, 8].map(y => [[-3.6, y], [3.6, y]]), stroke: '#14171d', sw: 1.6 });
      for (const z of [-1, 1]) box(p, [0, 8, z * 20.85], [17, 21, 3], 'light').decal(z > 0 ? 'front' : 'back', { polys: [0, 1].map(i => [[-5 + i * 5, -6], [-2 + i * 5, -6], [1 + i * 5, 6], [-2 + i * 5, 6]]), fill: b });
      const wash = [0, 1].map(i => S.line(p, C(0, 0, 16 - i * 3, 12).map(([x, z]) => [x, -25 - i * 8, z]), b, 1.6, { close: true, op: 0 }));
      return { p, fan, g, wash, s };
    });
    // 云台与防滚护架
    S.tube(r, [[-18, -24, 46], [-18, -42, 46], [-9, -52, 46], [9, -52, 46], [18, -42, 46], [18, -24, 46]], 2.6, 'light', 5);
    for (const s of [-1, 1]) box(r, [s * 17, -25.1, 46], [9, 8, 8], 'steel');
    const eye = S.g(r, [0, -37, 46]), ball = S.ball(eye, [0, 0, 0], 11.4, 'glass'); ball.decal([-.4, .4, 1], { polys: [[[-3, -3], [-1, -3], [3, 3], [1, 3]]], fill: '#cfe3ff' }); const pupil = ball.decal([.4, -.1, 1], { polys: [C(0, 0, 2.6, 8)], fill: b }); box(r, [0, -56.6, 46], [11, 4, 9], 'sig');
    // 折管滑橇
    for (const s of [-1, 1]) { S.seg(r, [s * 15, -20, 4], [s * 22, -40, 4], 2.2, 5, 'steel'); S.seg(r, [s * 15, -19, -30], [s * 22, -40, -30], 2.2, 5, 'steel'); S.tube(r, [[s * 22, -36, 26], [s * 22, -41, 20], [s * 22, -41, -40]], 2.4, 'light', 5); }
    // 地形网格：平时只剩一点余辉，扫过之后逐行亮起
    const GY = -104, H = (x, z) => { const m = (cx, cz, h, w) => h * Math.exp(-((x - cx) ** 2 + (z - cz) ** 2) / w); return GY + m(6, 34, 34, 620) + m(-44, 58, 17, 330) + m(48, 66, 14, 260) + m(-22, 10, 10, 260); };
    const xs = Array.from({ length: 15 }, (_, i) => -77 + i * 11), zs = Array.from({ length: 11 }, (_, i) => -10 + i * 11);
    const rows = zs.map(z => ({ z, l: S.line(S.root, xs.map(x => [x, H(x, z), z]), b, 1.3) })), cols = xs.filter((_, i) => i % 2 === 0).map(x => S.line(S.root, zs.map(z => [x, H(x, z), z]), b, 1));
    const apex = [0, -27, 46], beam = S.plane(S.root, [apex, [-77, GY, 0], [77, GY, 0]], b, { op: 0 }), edge = S.line(S.root, [[-77, GY, 0], [77, GY, 0]], u.h, 2.4, { op: 0 });
    const cone = [[-77, -10, 77, -10], [77, -10, 77, 100], [77, 100, -77, 100], [-77, 100, -77, -10]].map(([a, c, d, e]) => S.plane(S.root, [apex, [a, GY, c], [d, GY, e]], b, { op: 0 }));
    return (t, a) => {
      const on = a >= 0, lift = on ? T.hold(a, .2, 1.3, 6.1, 7.2) : 0, bob = Math.sin((t * Math.PI) / 2.8) * 2;
      r.at[1] = 34 + bob + 14 * lift; r.rot[2] = Math.sin(t * .8) * .8; r.rot[0] = on ? -4 * T.pulse(a - .2, 8, .16) : 0;
      const tilt = on ? 32 * T.hold(a, 0, .5, 1.1, 1.8) - 24 * T.hold(a, 5.6, 6.1, 6.6, 7.2) : 5 * Math.sin(t * .56);
      pods.forEach((q, i) => { q.p.rot[0] = -tilt * (on ? 1 : i ? 1 : -1); q.g.rot = tilt * 4; q.fan.rot = t * 50 + (on ? a * 420 : 0); q.fan.fill = on ? u.h : b; q.wash.forEach((w, j) => (w.op = on ? lift * (.5 + .4 * Math.sin(a * 9 + j * 2)) : 0)); });
      apex[1] = r.at[1] - 58; const sc = on ? T.ease(T.seg(a, 1.7, 4.6)) : 0, fade = on ? 1 - T.seg(a, 5.4, 6.8) : 0, act = on && a > 1.4 && a < 5.2, z = -10 + 110 * sc;
      cone.forEach(p => { p.verts[0] = apex; p.op = act ? .1 : 0; }); beam.verts = [apex, [-77, GY, z], [77, GY, z]]; beam.op = act && sc < 1 ? .34 : 0; edge.verts = xs.map(x => [x, H(x, z) + .6, z]); edge.op = act && sc < 1 ? 1 : 0;
      rows.forEach(q => { const seen = on && z >= q.z && sc > 0; q.l.op = .16 + (seen ? .84 * fade : 0); q.l.stroke = seen && z - q.z < 12 ? u.h : b; }); cols.forEach(l => (l.op = .1 + (on ? .5 * sc * fade : 0)));
      cores.forEach((c, i) => (c.mat = on || Math.floor(t / 1.4) % 3 === i ? 'glow' : 'sig')); slots.forEach((c, i) => (c.mat = on && Math.floor(a * 5) % 4 === i ? 'glow' : 'sig')); visor.mat = on || t % 5.6 < .4 ? 'glow' : 'sig'; pupil.op = on ? 1 : .6 + .4 * Math.sin(t * 1.1); eye.rot[1] = on ? 0 : 24 * Math.sin(t * .5);
    };
  },
};
SGVI.MECHS['06'] = {
  view: { yaw: -30, pitch: 15 }, scale: 1.1, cy: -2, dur: 7, hold: 3.2,
  build(S, u, T) {
    const V = SGVI, { box, R, C } = S, r = S.root, pk = u.c;
    const bolts = (s, f, pts, k = 1.5) => s.decal(f, { polys: pts.map(([x, y]) => C(x, y, k, 6)), fill: '#9fb0c7', stroke: '#0b0d11', sw: .7 }), four = (x, y) => [[-x, -y], [x, -y], [x, y], [-x, y]];
    // 八角底座，正面是长短不一的停留格
    const foot = S.cyl(r, [0, -103, 4], 'y', 84, 13, 8, 'steel', { r2: 78 }), deck = S.cyl(r, [0, -91, 4], 'y', 73, 11, 8, 'dark', { r2: 70 });
    foot.decal('front', { polys: [R(0, 0, 56, 8)], fill: '#0f1218', stroke: '#66748b', sw: .8 });
    const W = [3, 1, 3, 1]; let at = -26; const holds = W.map(w => { const c = at + w * 3.25; at += w * 6.5; return foot.decal('front', { polys: [R(c, 0, w * 6.5 - 2, 5)], fill: pk }); });
    for (const d of [[1, 0, 1], [-1, 0, 1], [1, 0, 0], [-1, 0, 0], [0, 0, -1], [1, 0, -1], [-1, 0, -1]]) { foot.decal(d, { polys: [R(0, 0, 26, 5)], fill: '#1b1f28' }); bolts(foot, d, four(27, 3.6), 1.1); }
    deck.decal('back', { line: [-3, 0, 3].map(y => [[-18, y], [18, y]]), stroke: '#4a5568', sw: 1.4 });
    // 四根节拍活塞：长 短 长 短
    const bars = [0, 1, 2, 3].map(i => { const x = -42 + i * 28, h = i % 2 ? 22 : 46; const seat = box(r, [x, -76.75, 44], [23, 17.5, 22], 'steel'); for (const f of ['front', 'back']) { seat.decal(f, { polys: [R(0, -2, 13, 3.4)], fill: '#14171d' }); bolts(seat, f, four(8.6, 6), 1); } if (i < 3) box(r, [x + 14, -79, 44], [3.4, 8, 14], 'sig'); const n = S.g(r, [x, -68, 44]); const b = box(n, [0, h / 2, 0], [16, h, 15], 'dark'); const cap = box(n, [0, h + 3, 0], [20, 7, 18], 'sig'); for (const f of ['front', 'back']) cap.decal(f, { polys: [C(-6, 0, 1.2, 6), C(6, 0, 1.2, 6)], fill: '#5b2443' }); n.h = h; n.lit = ['front', 'back', 'left', 'right'].map(f => { const d = b.decal(f, { polys: Array.from({ length: Math.floor((h - 4) / 6) }, (_, k) => R(0, -h / 2 + 6 + k * 6, 9, 3.6)), fill: pk }); return d; }); return n; });
    box(r, [0, -83.5, 58], [112, 4, 5], 'sig');
    // 赛璐珞架：两侧齿轨立柱，五张半透明原画前后叠着，本身就是洋葱皮
    const cogs = [];
    for (const s of [-1, 1]) {
      const post = box(r, [s * 58, -24, -14], [12, 123, 64], 'steel', { top: [1, .8] }), f = s < 0 ? 'left' : 'right';
      post.decal(f, { polys: [V.chamfer(-22, -42, 22, 42, 9)], fill: '#66748b', stroke: '#0b0d11', sw: 1 }); post.decal(f, { polys: [V.chamfer(-18.5, -38, 18.5, 38, 7)], fill: '#10131a' }); bolts(post, f, [...four(15, 33), ...four(27, 56)], 1.5);
      // 两枚齿轮咬合：中心距 = 齿顶加齿根，小轮错开半齿
      for (const [w, v, k, q] of [[0, 12, 14, 1], [4 * s, -8.4, 10, -1]]) { const c = [w, v]; const d = post.decal(f, { polys: [V.gear(k - 3.4, k, 8, ...c)], ph: q > 0 ? 0 : 11.4 * s, fill: q > 0 ? '#8494ad' : pk, stroke: '#0b0d11', c }); post.decal(f, { polys: [C(...c, 4, 8)], fill: '#1b1f28' }); d.dir = q * s; cogs.push(d); }
      post.decal('front', { polys: Array.from({ length: 9 }, (_, i) => R(0, -48 + i * 12, 5, 5)), fill: '#14171d' }); post.decal('back', { polys: Array.from({ length: 9 }, (_, i) => R(0, -48 + i * 12, 5, 5)), fill: '#14171d' });
    }
    const POSE = [[0, 24, 1], [0, 8, .94], [0, -10, 1], [0, -26, .62], [0, -10, 1]].map(([x, y, q], i) => ({ x: -26 + i * 13, y, q }));
    const cels = POSE.map((p, i) => { const n = S.g(r, [0, -26, 8 - i * 11]); const pl = S.plane(n, [[-48, -40, 0], [48, -40, 0], [48, 44, 0], [-48, 44, 0]], '#35506a', { op: .26, stroke: '#9fb0c7', sw: 1.2 }); const e = ['front', 'back'].map(f => { const m = f === 'front' ? 1 : -1; pl.decal(f, { polys: [R(0, 40.5, 96, 3.4)], fill: '#434c5e', op: 2 }); pl.decal(f, { polys: [-34, -11.5, 11.5, 34].map(x => R(x, 39, 5, 6)), fill: '#0b0d11', op: 2 }); if (i === 0 || i === 4) pl.decal(f, { polys: [[[-46, 4], [-14, 36], [-9, 36], [-46, -1]], [[-6, -38], [44, 12], [44, 2], [4, -38]]], fill: '#8fb3cc', op: .7 }); return pl.decal(f, { polys: [V.ngon(8, 1, 22.5).map(([a, b]) => [p.x * m + a * 11 * (2 - p.q), p.y - 2 + b * 11 * p.q])], fill: pk, op: 1, stroke: u.h, sw: 1 }); }); return { n, pl, e }; });
    const rail = box(r, [0, 42, -14], [132, 12, 60], 'steel', { top: [.92, .9] }); rail.decal('front', { polys: [R(0, 0, 100, 4)], fill: '#0f1218', stroke: '#66748b', sw: .7 }); for (const f of ['front', 'back']) bolts(rail, f, [[-57, -2.4], [57, -2.4], [-55, 3], [55, 3]], 1.2); const cue = rail.decal('front', { polys: [R(-40, 0, 14, 3)], fill: pk });
    // 节拍器机芯
    S.hull(r, [[-28, 47, -30], [28, 47, -30], [28, 47, 4], [-28, 47, 4], [-13, 108, -24], [13, 108, -24], [13, 108, -4], [-13, 108, -4]]).decal('front', { polys: [[[-20, -26], [20, -26], [10, 25], [-10, 25]]], fill: '#101722', stroke: '#66748b', sw: 1 });
    const core = r.solids.at(-1); core.decal('front', { polys: [[[-15, -24], [-10, -24], [3, 20], [-1, 20]]], fill: '#47596d', op: .55 }); bolts(core, 'front', [[-23.4, -28], [23.4, -28], [-11, 28], [11, 28]], 1.4); bolts(core, 'back', [[-23, -27], [23, -27], [-11, 27], [11, 27]], 1.4); core.decal('front', { line: Array.from({ length: 6 }, (_, i) => [[-5, -14 + i * 7], [5, -14 + i * 7]]), stroke: '#434c5e', sw: 1.2 }); core.decal('back', { polys: [R(0, -4, 24, 26)], fill: '#14171d' }); core.decal('back', { line: [-12, -6, 0, 6].map(y => [[-9, y], [9, y]]), stroke: '#4a5568', sw: 1.6 });
    box(r, [0, 111, -14], [18, 5, 14], 'light');
    const arm = S.g(r, [0, 54, 7]); S.tube(arm, [[0, 5.2, -.72], [0, 38, -5.24], [0, 58, -8]], 1.5, 'light', 5); const bob = box(arm, [0, 38, -5], [13, 11, 6], 'sig', { top: .7 }); S.cyl(r, [0, 53, 8], 'z', 6, 5, 8, 'light');
    S.under(V.ngon(8, 120, 22.5).map(([x, z]) => [x, -110, z]), pk, 1, .22, true);
    // 停留 3-1-3-1（秒）
    const B = [[0, 0], [1.05, 1], [1.4, 2], [2.45, 3]], CY = 2.8;
    // 活塞沉进缸座的那截不画：底面和灯格都收到缸口
    const sink = n => { const y = -68 - n.at[1]; n.solids[0].verts.forEach((v, i) => { if (i < 4) v[1] = y; }); const P = []; for (let k = 0; k < Math.floor((n.h - 4) / 6); k++) { const hi = 7.8 + k * 6, lo = Math.max(hi - 3.6, y); if (hi - lo > .3) P.push(R(0, (lo + hi) / 2 - n.h / 2, 9, hi - lo)); } n.lit.forEach(d => (d.polys = P)); };
    return (t, a) => {
      const on = a >= 0, idleBeat = Math.floor(t / 1.4) % 4, loc = on ? (a % CY) : 0, cur = on ? B.filter(q => q[0] <= loc).at(-1) : [0, idleBeat], since = on ? loc - cur[0] : t % 1.4, k = cur[1], live = !on || a < 5.6;
      bars.forEach((n, i) => { const hit = live && i === k ? 1 - T.snap(T.clamp(since / .3)) : 0; n.at[1] = -68 - (on ? 13 : 4) * hit; sink(n); const h = live && i === k; n.solids[1].mat = h ? 'glow' : 'sig'; n.lit.forEach(d => { d.fill = h ? u.h : pk; d.op = h ? 1 : .5; }); });
      holds.forEach((d, i) => { d.op = live && i === k ? 1 : .32; d.fill = d.op === 1 ? u.h : pk; });
      // 摆臂在两端停一停，手感像一格一格的原画
      const sw = Math.sin(((on ? a * 1.4 : t) * Math.PI) / 1.4); arm.rot[2] = (on ? 24 : 13) * Math.sign(sw) * Math.min(1, Math.abs(sw) * 1.5); bob.mat = Math.abs(sw) < .25 ? 'glow' : 'sig';
      cogs.forEach(d => (d.rot = d.ph + d.dir * T.tick(on ? a : t, on ? .7 : 1.4) * 45));
      const pull = on ? T.hold(a, 1.7, 2.5, 4.9, 5.7) : 0, close = on ? T.hold(a, 2.6, 3.1, 4.5, 4.9) : 0, seq = [0, 2, 3, 4], show = on ? (close > .5 ? seq[k] : [0, 1, 2, 3][k]) : idleBeat;
      cels.forEach((c, i) => { c.n.at[1] = -26 + (i === 1 ? 78 * pull : 0); c.n.at[2] = 8 - i * 11 + (i === 1 ? 27 * pull : i > 1 ? 11 * close : 0); c.n.rot[0] = i === 1 ? 10 * pull : 0; const h = i === show; c.pl.op = h ? .5 : .24; c.pl.stroke = h ? u.h : '#7b8fa6'; c.e.forEach(d => { d.op = h ? 2 : 1.3; d.fill = h ? u.h : pk; }); });
      cue.dx = [0, 24, 48, 72][k];
    };
  },
};

export const mountMachine = (id, host) => {
  const mech = SGVI.mech(id, host, { interactive: false, idle: false });
  return { act: () => { if (!mech.reduced()) mech.act(); }, idle: on => { mech.o.idle = on; mech.wake(); }, destroy: () => mech.destroy() };
};
