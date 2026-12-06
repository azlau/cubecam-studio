import * as C from '../js/cube.js';
const s0 = C.solved();
const eq = (a,b,m) => { if (a!==b) { console.log('FAIL', m, a, b); process.exitCode=1 } else console.log('ok', m) };
eq(C.validate(s0).ok, true, 'solved valid');
for (const f of 'URFDLB') eq(C.applyAlg(s0, `${f} ${f} ${f} ${f}`), s0, f+'^4 = id');
eq(C.applyAlg(s0, "R U R' U' ".repeat(6)), s0, 'sexy x6 = id');
const sc = C.randomScramble(30), st = C.applyAlg(s0, sc);
eq(C.validate(st).ok, true, 'scrambled valid');
// U turn moves F top row to L top row
const u = C.applyAlg(s0, 'U');
eq(u.slice(36,39), 'GGG', 'U: L top row gets green (F)');
eq(u.slice(9,12), 'BBB', 'U: R top row gets blue (B)');
const r = C.applyAlg(s0, 'R');
eq(r[2]+r[5]+r[8], 'GGG', "R: U right col gets green");
// invalid: swap two stickers of a corner (twist-like) -> errors
let bad = st.split(''); [bad[8], bad[9]] = [bad[9], bad[8]]; console.log('twist/swap errors:', C.validate(bad.join('')).errors);
// parity: swap two edges' stickers entirely
const p = C.applyAlg(s0,'');
let b2 = p.split(''); [b2[5], b2[7]] = [b2[7], b2[5]]; [b2[10], b2[19]] = [b2[19], b2[10]]; console.log('edge swap:', C.validate(b2.join('')).errors);
let b3 = p.split(''); [b3[5], b3[10]] = [b3[10], b3[5]]; console.log('edge flip:', C.validate(b3.join('')).errors);
// corner twist in place: URF corner U9 R1 F3 rotate
let b4 = p.split(''); const t=b4[8]; b4[8]=b4[9]; b4[9]=b4[20]; b4[20]=t; console.log('corner twist:', C.validate(b4.join('')).errors);
// face stickers rotation round trip
const fs = C.faceStickers(st, 'F', 1); eq(C.setFaceFromLocal(C.centersOnly(), 'F', 1, fs).slice(18,27), st.slice(18,27), 'rot roundtrip');
eq(C.validate(C.centersOnly()).ok, false, 'partial not ok'); console.log(C.validate(C.centersOnly()).errors);

// ---- orientation ----
eq(JSON.stringify(C.scheme({ top: 'W', front: 'G' })), JSON.stringify({ U: 'W', F: 'G', R: 'R', D: 'Y', L: 'O', B: 'B' }), 'WCA scheme');
eq(JSON.stringify(C.scheme({ top: 'Y', front: 'R' })), JSON.stringify({ U: 'Y', F: 'R', R: 'G', D: 'W', L: 'B', B: 'O' }), 'yellow top red front scheme');
eq(C.validate(C.solved(C.DEFAULT_ORIENTATION)).ok, true, 'solved in default orientation valid'); eq(JSON.stringify(C.DEFAULT_ORIENTATION), JSON.stringify({ top: 'W', front: 'G' }), 'default is white top, green front');
let threw = false; try { C.scheme({ top: 'W', front: 'Y' }); } catch { threw = true; } eq(threw, true, 'opposite top/front rejected');
// all 24 orientations of a state
const all24 = st => { const out = new Set(); let a = st; for (let i = 0; i < 6; i++) { a = i % 2 ? C.rotateCube(a, 'x') : C.rotateCube(a, 'z'); let b = a; for (let j = 0; j < 4; j++) { b = C.rotateCube(b, 'y'); out.add(b); } } return out; };
eq(all24(C.solved()).size, 24, '24 distinct orientations of solved');
const ors = []; for (const t of 'WYROGB') for (const f of 'WYROGB') if (C.adjacent(t, f)) ors.push({ top: t, front: f });
eq(ors.length, 24, '24 valid holding orientations');
let remapOk = 0;
for (let k = 0; k < 40; k++) {
  const o1 = ors[Math.floor(Math.random() * 24)], o2 = ors[Math.floor(Math.random() * 24)], sc = C.randomScramble(20);
  const s1 = C.applyAlg(C.solved(o1), sc), sc2 = C.remapAlg(sc, o1, o2), s2 = C.applyAlg(C.solved(o2), sc2);
  if (all24(s1).has(s2) && C.remapAlg(sc2, o2, o1) === C.parseAlg(sc).map(m => m.f + ['', '', '2', "'"][m.n]).join(' ')) remapOk++;
}
eq(remapOk, 40, 'remapped scramble gives the same physical cube (40 random cases) and round-trips');
// the turning layer (js/cube3d.js): fully turned, every sticker on the layer lands where the move's state puts it
const G = await import('../js/cube3d.js');
const mv3 = (R, v) => R.map(r => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
const ids = Array.from({ length: 54 }, (_, i) => String.fromCharCode(48 + i)).join('');
let landed = 0, layerOk = 0;
for (const f of 'URFDLB') for (const x of ['', "'", '2']) {
  const tr = G.layerTurn({ move: f + x }, 1), post = C.applyAlg(ids, f + x);
  if (tr.layer.size === 21) layerOk++;
  for (const i of tr.layer) { const p = mv3(tr.R, G.stickerCenter(i)), q = G.stickerCenter(post.indexOf(ids[i])); if (Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-9) landed++; }
}
eq(layerOk, 18, 'each move turns 21 stickers'); eq(landed, 18 * 21, 'turning a layer all the way puts every sticker where the move does (18 moves)');
eq(G.turnProgress({ f0: 10, f1: 20 }, 15), 0.5, 'turn eased: halfway at the middle frame'); eq(G.turnProgress({ f0: 10, f1: 20 }, 10), 0, 'not turned on the first frame');
