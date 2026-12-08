// engine.js: grids and GPU wind solvers shared by bake.html (which pre-computes the fields) and index.html.
// The 2D solver is ported from iharfa/hulhumale-wind (used with permission); the 3D pass for Malé is new.
(function () {
'use strict';
const RAW = window.WIND_DATA;
const [LAT0, LON0, KX, KY] = RAW.origin;
const LL = (x, y) => [LON0 + x / KX, LAT0 + y / KY];
const XY = (lo, la) => [(lo - LON0) * KX, (la - LAT0) * KY];
const dec = (a, s) => { s = s || 1; const o = []; let x = 0, y = 0; for (let i = 0; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; o.push([x / s, y / s]); } return o; };
const area2 = p => { let a = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j][0] + p[i][0]) * (p[j][1] - p[i][1]); return Math.abs(a / 2); };

const G = {
  land: RAW.land.map(l => ({male: !!l[0], pts: dec(l[1])})),
  bldg: RAW.bldg.map(b => ({h: b[0], pts: dec(b[1])})),
  blocks: RAW.maleBlocks.map(b => ({h: b[0], rings: b.slice(1).map(r => dec(r))})),
  roads: RAW.male.roads.map(r => ({w: r[0], pts: dec(r[1])})),
  open: RAW.male.open.map(o => ({pts: dec(o[1])})),
  fp: RAW.hulfp.map(b => ({h: b[0], pts: dec(b[1], 10)}))
};
for (const b of G.bldg) if (!b.h) { b.est = 1; const a = area2(b.pts); b.h = a > 700 ? 24 : a > 200 ? 14 : 7; }

const U0 = 0.08;
const TK = window.__WINDTEST || 1;   // test-only coarsening

// ---------- grids (i east, j north, j = 0 at the south edge) ----------
function worldGrid(key, name, x0, y0, x1, y1, dx) {
  dx *= TK; const NX = Math.ceil((x1 - x0) / dx), NY = Math.ceil((y1 - y0) / dx);
  return {key, name, NX, NY, dx, lonW: LL(x0, 0)[0], lonE: LL(x0 + NX * dx, 0)[0], latS: LL(0, y0)[1], latN: LL(0, y0 + NY * dx)[1]};
}
// Hulhumalé: exactly the original's grid, the footprint bounding box plus 40 cells at 6 m
const ORIG = {lat0: 4.215, lon0: 73.54}; ORIG.kx = 111320 * Math.cos(ORIG.lat0 * Math.PI / 180); ORIG.ky = 110574;
function hulGrid() {
  const DX = 6 * TK, PAD = Math.round(40 / TK); let e1 = 1e9, e2 = -1e9, n1 = 1e9, n2 = -1e9;
  for (const b of G.fp) for (const [x, y] of b.pts) { const [lo, la] = LL(x, y); const e = (lo - ORIG.lon0) * ORIG.kx, n = (la - ORIG.lat0) * ORIG.ky; e1 = Math.min(e1, e); e2 = Math.max(e2, e); n1 = Math.min(n1, n); n2 = Math.max(n2, n); }
  const e0 = e1 - PAD * DX, n0 = n1 - PAD * DX, NX = Math.ceil((e2 - e1) / DX) + 2 * PAD, NY = Math.ceil((n2 - n1) / DX) + 2 * PAD;
  const lon = e => ORIG.lon0 + e / ORIG.kx, lat = n => ORIG.lat0 + n / ORIG.ky;
  return {key: 'hul', name: 'Hulhumalé', NX, NY, dx: DX, lonW: lon(e0), lonE: lon(e0 + NX * DX), latS: lat(n0), latN: lat(n0 + NY * DX), orig: true};
}
const AREAS = {
  male: Object.assign(worldGrid('male', 'Malé', -3100, -4450, -300, -1900, 3.5), {nested: {x0: -3350, y0: -4700, x1: -50, y1: -1700, dx: 10, nz: 16}}),
  air: worldGrid('air', 'Airport and highway', -1300, -3700, 2150, -150, 6),
  hul: hulGrid()
};
for (const g of Object.values(AREAS)) {
  g.corners = [[g.lonW, g.latN], [g.lonE, g.latN], [g.lonE, g.latS], [g.lonW, g.latS]];
  // world metres -> grid cells is affine: i = ax*x + bx, j = ay*y + by
  g.ax = g.NX / ((g.lonE - g.lonW) * KX); g.bx = (LON0 - g.lonW) / (g.lonE - g.lonW) * g.NX;
  g.ay = g.NY / ((g.latN - g.latS) * KY); g.by = (LAT0 - g.latS) / (g.latN - g.latS) * g.NY;
  g.cellOf = (lon, lat) => [Math.floor((lon - g.lonW) / (g.lonE - g.lonW) * g.NX), Math.floor((lat - g.latS) / (g.latN - g.latS) * g.NY)];
}

// ---------- rasterise solids and land for a grid ----------
function rasterise(g) {
  const c = document.createElement('canvas'); c.width = g.NX; c.height = g.NY;
  const x = c.getContext('2d', {willReadFrequently: true});
  const tf = () => x.setTransform(g.ax, 0, 0, g.ay, g.bx, g.by);
  const poly = pts => { x.beginPath(); pts.forEach((p, i) => i ? x.lineTo(p[0], p[1]) : x.moveTo(p[0], p[1])); x.closePath(); };
  const solid = new Uint8Array(g.NX * g.NY), land = new Uint8Array(g.NX * g.NY);
  if (g.orig) {   // as the original: white footprints on a clear canvas, any coverage counts as solid
    tf(); x.fillStyle = '#fff'; for (const b of G.fp) { poly(b.pts); x.fill(); }
    const px = x.getImageData(0, 0, g.NX, g.NY).data; for (let k = 0; k < solid.length; k++) solid[k] = px[k * 4] > 127 ? 1 : 0;
  } else {        // Malé as blocks between its mapped roads, lanes and open spaces, plus mapped buildings
    x.fillStyle = '#fff'; x.fillRect(0, 0, g.NX, g.NY); tf(); x.fillStyle = '#000';
    for (const L of G.land) if (L.male) { poly(L.pts); x.fill(); }
    for (const b of G.bldg) { poly(b.pts); x.fill(); }
    for (const b of G.fp) { poly(b.pts); x.fill(); }
    x.strokeStyle = '#fff'; x.lineCap = 'round'; x.lineJoin = 'round';
    for (const r of G.roads) { x.lineWidth = Math.max(r.w, 4.5); x.beginPath(); r.pts.forEach((p, i) => i ? x.lineTo(p[0], p[1]) : x.moveTo(p[0], p[1])); x.stroke(); }
    x.fillStyle = '#fff'; for (const o of G.open) { poly(o.pts); x.fill(); }
    const px = x.getImageData(0, 0, g.NX, g.NY).data; for (let k = 0; k < solid.length; k++) solid[k] = px[k * 4] < 128 ? 1 : 0;
  }
  x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, g.NX, g.NY); x.fillStyle = '#000'; x.fillRect(0, 0, g.NX, g.NY);
  tf(); x.fillStyle = '#fff'; for (const L of G.land) { poly(L.pts); x.fill(); }
  const lp = x.getImageData(0, 0, g.NX, g.NY).data; for (let k = 0; k < land.length; k++) land[k] = lp[k * 4] >= 128 ? 1 : 0;
  return {solid, land};
}

// ---------- WebGL helpers ----------
function glKit(W, H) {
  const glc = document.createElement('canvas'); glc.width = W; glc.height = H;
  const gl = glc.getContext('webgl2', {antialias: false, depth: false, preserveDrawingBuffer: false});
  if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw new Error('This browser has no WebGL2 float rendering. Try desktop Chrome or Edge.');
  const VS = `#version 300 es
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}`;
  const prog = fs => {
    const p = gl.createProgram();
    [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]].forEach(([t, src]) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); gl.attachShader(p, s); });
    gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); for (let i = 0; i < n; i++) { const nm = gl.getActiveUniform(p, i).name; u[nm.replace('[0]', '')] = gl.getUniformLocation(p, nm); }
    return {p, u};
  };
  const tex = (ifmt, fmt, type, data, w, h) => {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w || W, h || H, 0, fmt, type, data || null);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  };
  const fbo = ts => { const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); ts.forEach((t, k) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + k, gl.TEXTURE_2D, t, 0)); gl.drawBuffers(ts.map((_, k) => gl.COLOR_ATTACHMENT0 + k)); if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Float framebuffer not supported'); return fb; };
  const bind = (pr, names, list) => list.forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(pr.u[names[i]], i); });
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  return {gl, glc, prog, tex, fbo, bind, lose: () => { const e = gl.getExtension('WEBGL_lose_context'); if (e) e.loseContext(); }};
}

// ---------- 2D street-level lattice Boltzmann (the original's solver) ----------
const C2 = `#version 300 es
precision highp float;precision highp int;
const ivec2 E[9]=ivec2[9](ivec2(0,0),ivec2(1,0),ivec2(0,1),ivec2(-1,0),ivec2(0,-1),ivec2(1,1),ivec2(-1,1),ivec2(-1,-1),ivec2(1,-1));
const int O[9]=int[9](0,3,4,1,2,7,8,5,6);
const float W[9]=float[9](4./9.,1./9.,1./9.,1./9.,1./9.,1./36.,1./36.,1./36.,1./36.);
float feq(int i,float r,vec2 u){float cu=3.*dot(vec2(E[i]),u);return W[i]*r*(1.+cu+.5*cu*cu-1.5*dot(u,u));}
`;
const STEP2 = C2 + `
uniform highp sampler2D A,B,C,S,T;uniform vec2 U;uniform float tau0,cs,init,spw,pull,useT;uniform ivec2 N;
layout(location=0) out vec4 oA;layout(location=1) out vec4 oB;layout(location=2) out vec4 oC;
float gf(ivec2 p,int i){return i<4?texelFetch(A,p,0)[i]:(i<8?texelFetch(B,p,0)[i-4]:texelFetch(C,p,0).x);}
bool solid(ivec2 p){return texelFetch(S,p,0).r>.5;}
void main(){
 ivec2 p=ivec2(gl_FragCoord.xy);float f[9];bool s=solid(p);
 if(init>.5||s){for(int i=0;i<9;i++)f[i]=feq(i,1.,s?vec2(0):U);}
 else{
  for(int i=0;i<9;i++){ivec2 q=p-E[i];
   if(any(lessThan(q,ivec2(0)))||any(greaterThanEqual(q,N)))f[i]=feq(i,1.,U);
   else if(solid(q))f[i]=gf(p,O[i]);   // half-way bounce-back off building walls
   else f[i]=gf(q,i);}
  float r=0.;vec2 m=vec2(0);
  for(int i=0;i<9;i++){r+=f[i];m+=vec2(E[i])*f[i];}
  vec2 u=m/r;float l=length(u);if(l>.3)u*=.3/l;
  float fe[9];float pxx=0.,pyy=0.,pxy=0.;
  for(int i=0;i<9;i++){fe[i]=feq(i,r,u);float d=f[i]-fe[i];vec2 c=vec2(E[i]);pxx+=c.x*c.x*d;pyy+=c.y*c.y*d;pxy+=c.x*c.y*d;}
  float Q=sqrt(pxx*pxx+pyy*pyy+2.*pxy*pxy);
  float tau=.5*(tau0+sqrt(tau0*tau0+18.*cs*cs*Q/r));   // Smagorinsky eddy viscosity
  float d=float(min(min(p.x,p.y),min(N.x-1-p.x,N.y-1-p.y)));
  float sg=clamp(1.-d/spw,0.,1.);sg=sg*sg*.3;          // sponge: edges relax to the open-sea wind
  // weak pull from the air above: towards the open-sea wind (as the original), or towards the 3D wind field (Malé)
  vec2 tv=U;float tp=pull;if(useT>.5){vec4 t=texelFetch(T,p,0);tv=t.xy;tp=t.z;}
  for(int i=0;i<9;i++){f[i]-=(f[i]-fe[i])/tau;f[i]=mix(f[i],feq(i,1.,tv),tp);f[i]=mix(f[i],feq(i,1.,U),sg);}
  if(!(r>.2&&r<5.))for(int i=0;i<9;i++)f[i]=feq(i,1.,U);
 }
 oA=vec4(f[0],f[1],f[2],f[3]);oB=vec4(f[4],f[5],f[6],f[7]);oC=vec4(f[8],0,0,1);
}`;
const AVG2 = C2 + `
uniform highp sampler2D A,B,C,P,S;uniform float a;out vec4 o;
void main(){ivec2 p=ivec2(gl_FragCoord.xy);if(texelFetch(S,p,0).r>.5){o=vec4(0);return;}
 vec4 x=texelFetch(A,p,0),y=texelFetch(B,p,0);float z=texelFetch(C,p,0).x;
 float r=x.x+x.y+x.z+x.w+y.x+y.y+y.z+y.w+z;
 vec2 u=vec2(x.y-x.w+y.y-y.z-y.w+z,x.z-y.x+y.y+y.z-y.w-z)/r;
 o=mix(texelFetch(P,p,0),vec4(u,length(u),1),a);}`;

function sim2d(g, ras, opts) {
  opts = opts || {};
  const {NX, NY} = g, K = glKit(NX, NY), gl = K.gl;
  const S = K.tex(gl.R8, gl.RED, gl.UNSIGNED_BYTE, ras.solid.map(v => v ? 255 : 0));
  const T = opts.target ? K.tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, opts.target) : K.tex(gl.RGBA32F, gl.RGBA, gl.FLOAT, null, 1, 1);
  const F = [0, 1].map(() => [0, 1, 2].map(() => K.tex(gl.RGBA32F, gl.RGBA, gl.FLOAT)));
  const FB = F.map(K.fbo);
  const V = [0, 1].map(() => K.tex(gl.RGBA32F, gl.RGBA, gl.FLOAT)); const VB = V.map(t => K.fbo([t]));
  const pS = K.prog(STEP2), pA = K.prog(AVG2);
  let cur = 0, vc = 0, U = [0, U0];
  const vbuf = new Float32Array(NX * NY * 4);
  gl.viewport(0, 0, NX, NY);
  function run(n, init) {
    gl.useProgram(pS.p);
    gl.uniform2f(pS.u.U, U[0], U[1]); gl.uniform1f(pS.u.tau0, 0.505); gl.uniform1f(pS.u.cs, 0.2); gl.uniform1f(pS.u.spw, Math.max(6, 24 / TK));
    gl.uniform2i(pS.u.N, NX, NY); gl.uniform1f(pS.u.init, init ? 1 : 0); gl.uniform1f(pS.u.pull, opts.pull == null ? 0.006 : opts.pull); gl.uniform1f(pS.u.useT, opts.target ? 1 : 0);
    for (let k = 0; k < n; k++) { gl.bindFramebuffer(gl.FRAMEBUFFER, FB[1 - cur]); K.bind(pS, ['A', 'B', 'C', 'S', 'T'], [...F[cur], S, T]); gl.drawArrays(gl.TRIANGLES, 0, 3); cur = 1 - cur; }
  }
  const api = {
    g, glc: K.glc, vbuf, steps: 0,
    setDir(deg) { const t = (deg + 180) * Math.PI / 180; U = [U0 * Math.sin(t), U0 * Math.cos(t)]; },
    init() { run(1, true); run(1, true); api.average(1); api.average(1); api.steps = 0; },
    run(n) { run(n, false); api.steps += n; },
    average(a) { gl.useProgram(pA.p); gl.uniform1f(pA.u.a, a); gl.bindFramebuffer(gl.FRAMEBUFFER, VB[1 - vc]); K.bind(pA, ['A', 'B', 'C', 'P', 'S'], [...F[cur], V[vc], S]); gl.drawArrays(gl.TRIANGLES, 0, 3); vc = 1 - vc; },
    read() { gl.bindFramebuffer(gl.FRAMEBUFFER, VB[vc]); gl.readPixels(0, 0, NX, NY, gl.RGBA, gl.FLOAT, vbuf); return vbuf; },
    finish() { gl.finish(); },
    dispose: K.lose
  };
  return api;
}

// ---------- 3D lattice Boltzmann (D3Q19) for the flow over and around Malé ----------
// z-slices are tiled into one 2D atlas texture; buildings are solid columns of their own height.
const STEP3 = `#version 300 es
precision highp float;precision highp int;
uniform highp sampler2D F0,F1,F2,F3,F4,S;uniform vec2 U;uniform float tau0,cs,init,spw,dz,pull;uniform ivec3 N;uniform int TX;
layout(location=0) out vec4 o0;layout(location=1) out vec4 o1;layout(location=2) out vec4 o2;layout(location=3) out vec4 o3;layout(location=4) out vec4 o4;
const ivec3 E[19]=ivec3[19](ivec3(0,0,0),ivec3(1,0,0),ivec3(-1,0,0),ivec3(0,1,0),ivec3(0,-1,0),ivec3(0,0,1),ivec3(0,0,-1),
 ivec3(1,1,0),ivec3(-1,-1,0),ivec3(1,-1,0),ivec3(-1,1,0),ivec3(1,0,1),ivec3(-1,0,-1),ivec3(1,0,-1),ivec3(-1,0,1),ivec3(0,1,1),ivec3(0,-1,-1),ivec3(0,1,-1),ivec3(0,-1,1));
const int O[19]=int[19](0,2,1,4,3,6,5,8,7,10,9,12,11,14,13,16,15,18,17);
const float W[19]=float[19](1./3.,1./18.,1./18.,1./18.,1./18.,1./18.,1./18.,1./36.,1./36.,1./36.,1./36.,1./36.,1./36.,1./36.,1./36.,1./36.,1./36.,1./36.,1./36.);
float feq(int i,float r,vec3 u){float cu=3.*dot(vec3(E[i]),u);return W[i]*r*(1.+cu+.5*cu*cu-1.5*dot(u,u));}
ivec2 at(ivec3 q){return ivec2((q.z%TX)*N.x+q.x,(q.z/TX)*N.y+q.y);}
float gf(ivec2 a,int i){int t=i/4,c=i-t*4;vec4 v=t==0?texelFetch(F0,a,0):t==1?texelFetch(F1,a,0):t==2?texelFetch(F2,a,0):t==3?texelFetch(F3,a,0):texelFetch(F4,a,0);return v[c];}
vec3 prof(int z){float h=(float(z)+.5)*dz;return vec3(U*pow(h/10.,.11),0.);}   // open-sea wind profile, 1/7-ish power law
void main(){
 ivec2 a=ivec2(gl_FragCoord.xy);int tx=a.x/N.x,ty=a.y/N.y;int z=ty*TX+tx;ivec3 p=ivec3(a.x-tx*N.x,a.y-ty*N.y,z);
 if(z>=N.z){o0=vec4(0);o1=vec4(0);o2=vec4(0);o3=vec4(0);o4=vec4(0);return;}
 float f[19];bool s=texelFetch(S,a,0).r>.5;vec3 up=prof(z);
 if(init>.5||s){for(int i=0;i<19;i++)f[i]=feq(i,1.,s?vec3(0):up);}
 else{
  for(int i=0;i<19;i++){ivec3 q=p-E[i];
   if(q.z<0)f[i]=gf(a,O[i]);                                                  // ground: no-slip
   else if(q.x<0||q.y<0||q.x>=N.x||q.y>=N.y||q.z>=N.z)f[i]=feq(i,1.,prof(min(q.z,N.z-1)));
   else if(texelFetch(S,at(q),0).r>.5)f[i]=gf(a,O[i]);                       // building walls and roofs
   else f[i]=gf(at(q),i);}
  float r=0.;vec3 m=vec3(0);for(int i=0;i<19;i++){r+=f[i];m+=vec3(E[i])*f[i];}
  vec3 u=m/r;float l=length(u);if(l>.3)u*=.3/l;
  float fe[19];float pxx=0.,pyy=0.,pzz=0.,pxy=0.,pxz=0.,pyz=0.;
  for(int i=0;i<19;i++){fe[i]=feq(i,r,u);float d=f[i]-fe[i];vec3 c=vec3(E[i]);pxx+=c.x*c.x*d;pyy+=c.y*c.y*d;pzz+=c.z*c.z*d;pxy+=c.x*c.y*d;pxz+=c.x*c.z*d;pyz+=c.y*c.z*d;}
  float Q=sqrt(pxx*pxx+pyy*pyy+pzz*pzz+2.*(pxy*pxy+pxz*pxz+pyz*pyz));
  float tau=.5*(tau0+sqrt(tau0*tau0+18.*cs*cs*Q/r));
  float d=float(min(min(min(p.x,p.y),min(N.x-1-p.x,N.y-1-p.y)),N.z-1-z));
  float sg=clamp(1.-d/spw,0.,1.);sg=sg*sg*.3;sg=max(sg,pull);
  for(int i=0;i<19;i++){f[i]-=(f[i]-fe[i])/tau;f[i]=mix(f[i],feq(i,1.,up),sg);}
  if(!(r>.2&&r<5.))for(int i=0;i<19;i++)f[i]=feq(i,1.,up);
 }
 o0=vec4(f[0],f[1],f[2],f[3]);o1=vec4(f[4],f[5],f[6],f[7]);o2=vec4(f[8],f[9],f[10],f[11]);o3=vec4(f[12],f[13],f[14],f[15]);o4=vec4(f[16],f[17],f[18],0);
}`;
const AVG3 = `#version 300 es
precision highp float;precision highp int;
uniform highp sampler2D F0,F1,F2,F3,F4,S,P;uniform float a;out vec4 o;
const ivec3 E[19]=ivec3[19](ivec3(0,0,0),ivec3(1,0,0),ivec3(-1,0,0),ivec3(0,1,0),ivec3(0,-1,0),ivec3(0,0,1),ivec3(0,0,-1),
 ivec3(1,1,0),ivec3(-1,-1,0),ivec3(1,-1,0),ivec3(-1,1,0),ivec3(1,0,1),ivec3(-1,0,-1),ivec3(1,0,-1),ivec3(-1,0,1),ivec3(0,1,1),ivec3(0,-1,-1),ivec3(0,1,-1),ivec3(0,-1,1));
void main(){ivec2 p=ivec2(gl_FragCoord.xy);if(texelFetch(S,p,0).r>.5){o=vec4(0);return;}
 vec4 t[5];t[0]=texelFetch(F0,p,0);t[1]=texelFetch(F1,p,0);t[2]=texelFetch(F2,p,0);t[3]=texelFetch(F3,p,0);t[4]=texelFetch(F4,p,0);
 float r=0.;vec3 m=vec3(0);for(int i=0;i<19;i++){float f=t[i/4][i-(i/4)*4];r+=f;m+=vec3(E[i])*f;}
 if(r<=0.){o=texelFetch(P,p,0);return;}
 o=mix(texelFetch(P,p,0),vec4(m/r,1),a);}`;

function sim3d(g) {
  const n = g.nested, dx = n.dx * TK, NX = Math.ceil((n.x1 - n.x0) / dx), NY = Math.ceil((n.y1 - n.y0) / dx), NZ = Math.max(4, Math.round(n.nz * 10 / dx));
  const TX = Math.ceil(Math.sqrt(NZ)), TY = Math.ceil(NZ / TX), AW = NX * TX, AH = NY * TY;
  // column heights from Malé's blocks and the other mapped buildings
  const c = document.createElement('canvas'); c.width = NX; c.height = NY; const x = c.getContext('2d', {willReadFrequently: true});
  x.fillStyle = '#000'; x.fillRect(0, 0, NX, NY); x.setTransform(1 / dx, 0, 0, 1 / dx, -n.x0 / dx, -n.y0 / dx);
  const fillH = (rings, h) => { const v = Math.max(0, Math.min(255, Math.round(h))); x.fillStyle = `rgb(${v},${v},${v})`; x.beginPath(); for (const r of rings) r.forEach((p, i) => i ? x.lineTo(p[0], p[1]) : x.moveTo(p[0], p[1])); x.fill('evenodd'); };
  for (const b of G.blocks) fillH(b.rings, b.h);
  for (const b of G.bldg) fillH([b.pts], b.h);
  const hp = x.getImageData(0, 0, NX, NY).data, H = new Float32Array(NX * NY); for (let k = 0; k < H.length; k++) H[k] = hp[k * 4];
  const sol = new Uint8Array(AW * AH);
  for (let z = 0; z < NZ; z++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) if (H[j * NX + i] > (z + .5) * dx) sol[((Math.floor(z / TX)) * NY + j) * AW + (z % TX) * NX + i] = 255;
  for (let z = NZ; z < TX * TY; z++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) sol[((Math.floor(z / TX)) * NY + j) * AW + (z % TX) * NX + i] = 255;
  const K = glKit(AW, AH), gl = K.gl;
  const S = K.tex(gl.R8, gl.RED, gl.UNSIGNED_BYTE, sol);
  const F = [0, 1].map(() => [0, 1, 2, 3, 4].map(() => K.tex(gl.RGBA32F, gl.RGBA, gl.FLOAT))), FB = F.map(K.fbo);
  const V = [0, 1].map(() => K.tex(gl.RGBA32F, gl.RGBA, gl.FLOAT)), VB = V.map(t => K.fbo([t]));
  const pS = K.prog(STEP3), pA = K.prog(AVG3);
  let cur = 0, vc = 0, U = [0, U0];
  gl.viewport(0, 0, AW, AH);
  const names = ['F0', 'F1', 'F2', 'F3', 'F4'];
  function run(k, init) {
    gl.useProgram(pS.p); gl.uniform2f(pS.u.U, U[0], U[1]); gl.uniform1f(pS.u.tau0, 0.505); gl.uniform1f(pS.u.cs, 0.2); gl.uniform1f(pS.u.spw, Math.max(4, 16 / TK));
    gl.uniform1f(pS.u.dz, dx); gl.uniform1f(pS.u.pull, 0.002); gl.uniform3i(pS.u.N, NX, NY, NZ); gl.uniform1i(pS.u.TX, TX); gl.uniform1f(pS.u.init, init ? 1 : 0);
    for (let s = 0; s < k; s++) { gl.bindFramebuffer(gl.FRAMEBUFFER, FB[1 - cur]); K.bind(pS, [...names, 'S'], [...F[cur], S]); gl.drawArrays(gl.TRIANGLES, 0, 3); cur = 1 - cur; }
  }
  const buf = new Float32Array(AW * AH * 4);
  const api = {
    NX, NY, NZ, dx, x0: n.x0, y0: n.y0, steps: 0, cells: NX * NY * NZ,
    setDir(deg) { const t = (deg + 180) * Math.PI / 180; U = [U0 * Math.sin(t), U0 * Math.cos(t)]; },
    init() { run(1, true); run(1, true); api.average(1); api.average(1); api.steps = 0; },
    run(k) { run(k, false); api.steps += k; },
    average(a) { gl.useProgram(pA.p); gl.uniform1f(pA.u.a, a); gl.bindFramebuffer(gl.FRAMEBUFFER, VB[1 - vc]); K.bind(pA, [...names, 'S', 'P'], [...F[cur], S, V[vc]]); gl.drawArrays(gl.TRIANGLES, 0, 3); vc = 1 - vc; },
    // mean velocity (lattice units) at layer z: Float32Array NX*NY*4 (ux, uy, uz, fluid)
    layer(z) { gl.bindFramebuffer(gl.FRAMEBUFFER, VB[vc]); const o = new Float32Array(NX * NY * 4); gl.readPixels((z % TX) * NX, Math.floor(z / TX) * NY, NX, NY, gl.RGBA, gl.FLOAT, o); return o; },
    finish() { gl.finish(); },
    dispose: K.lose
  };
  return api;
}

// Street-level pull targets for the Malé grid from the 3D result: open water and open ground follow the 3D wind at 10 m,
// streets follow 80% of the 3D wind at about twice the block height (35 m), which drives the air in street canyons. Returns RGBA32F data (ux, uy, pull, 0) per cell.
function nestedTargets(g, ras, s3) {
  const L0 = s3.layer(0), L1 = s3.layer(Math.min(1, s3.NZ - 1)), Lr = s3.layer(Math.min(Math.round(35 / s3.dx - .5), s3.NZ - 1));
  const out = new Float32Array(g.NX * g.NY * 4);
  const samp = (Ls, wx, wy) => {   // fluid-weighted bilinear sample of one or more layers
    const fx = (wx - s3.x0) / s3.dx - .5, fy = (wy - s3.y0) / s3.dx - .5, i0 = Math.floor(fx), j0 = Math.floor(fy);
    let sx = 0, sy = 0, sw = 0;
    for (const L of Ls) for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) {
      const i = Math.min(s3.NX - 1, Math.max(0, i0 + di)), j = Math.min(s3.NY - 1, Math.max(0, j0 + dj)), k = (j * s3.NX + i) * 4;
      const w = (di ? fx - i0 : 1 - fx + i0) * (dj ? fy - j0 : 1 - fy + j0) * L[k + 3]; sx += L[k] * w; sy += L[k + 1] * w; sw += w;
    }
    return sw > 1e-6 ? [sx / sw, sy / sw] : null;
  };
  for (let j = 0; j < g.NY; j++) for (let i = 0; i < g.NX; i++) {
    const c = j * g.NX + i; if (ras.solid[c]) continue;
    const wx = (i + .5 - g.bx) / g.ax, wy = (j + .5 - g.by) / g.ay;
    const inMale = ras.land[c] && wx < -600;   // Malé's streets (other land here is open ground)
    const v = inMale ? samp([Lr], wx, wy) : (samp([L0, L1], wx, wy) || samp([Lr], wx, wy));
    if (!v) continue;
    const k = c * 4; if (inMale) { out[k] = .8 * v[0]; out[k + 1] = .8 * v[1]; out[k + 2] = .02; } else { out[k] = v[0]; out[k + 1] = v[1]; out[k + 2] = .01; }
  }
  return out;
}

window.WindEngine = {RAW, G, LL, XY, dec, AREAS, U0, rasterise, sim2d, sim3d, nestedTargets, ORIG};
})();
