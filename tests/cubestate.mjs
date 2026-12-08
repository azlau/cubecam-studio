// The cube state on each frame of a labels.json, as the annotator computes it: the start state (cube.state), each
// section of cube.sections from its frame on (cube.turns_from, the first version: centers only from there), and the
// moves, each from the frame it ends on, applied to the section it ends in.
import { applyAlg } from '../js/cube.js';
export function cubeStateAt(L) {
  const secs = [...(L.cube.sections || [])];
  if (Number.isInteger(L.cube.turns_from) && L.cube.turns_from > 0 && !secs.some(x => x.f === L.cube.turns_from)) secs.push({ f: L.cube.turns_from, state: L.cube.state.replace(/./g, (c, i) => i % 9 === 4 ? c : '?') });
  const ev = [...(L.moves || []).map(m => ({ f: m.f1, m })), ...secs.map(x => ({ f: x.f, x }))].sort((p, q) => p.f - q.f || (p.x ? 1 : 0) - (q.x ? 1 : 0));
  const steps = []; let s = L.cube.state;
  for (const e of ev) { s = e.x ? e.x.state : e.m.move === '?' ? s.replace(/./g, (c, i) => i % 9 === 4 ? c : '?') : applyAlg(s, e.m.move); steps.push({ f: e.f, s }); } // '?': a turn of unknown kind
  return f => { let r = L.cube.state; for (const x of steps) if (x.f <= f) r = x.s; else break; return r; };
}
