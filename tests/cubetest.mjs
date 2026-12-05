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
