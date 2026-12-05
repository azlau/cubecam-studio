// Top / front color picker for the scramble holding orientation.
import { COLORS, COLOR_KEYS, adjacent, scheme } from './cube.js';
import { esc } from './util.js';

// Renders into `el`. onChange(newOrientation, oldOrientation) fires after every change.
export function orientPicker(el, initial, onChange) {
  let value = { ...initial };
  const row = (kind, label) => `<div class="opick-row"><span>${label}</span><div class="opick-sw" role="radiogroup" aria-label="${label} color">${COLOR_KEYS.map(c => {
    const on = value[kind] === c, ok = kind === 'top' || adjacent(value.top, c);
    return `<button type="button" role="radio" data-${kind}="${c}" aria-checked="${on}" ${ok ? '' : 'disabled'} style="background:${COLORS[c].hex}" title="${esc(COLORS[c].name)}${ok ? '' : ' (opposite the top)'}"></button>`;
  }).join('')}</div></div>`;
  const draw = () => {
    const s = scheme(value);
    el.innerHTML = `<div class="opick">${row('top', 'Top')}${row('front', 'Front')}
      <div class="opick-sum">Right: <i style="background:${COLORS[s.R].hex}"></i>${esc(COLORS[s.R].name)} · Bottom: <i style="background:${COLORS[s.D].hex}"></i>${esc(COLORS[s.D].name)}</div></div>`;
  };
  el.onclick = e => {
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    const old = { ...value };
    if (b.dataset.top) {
      value.top = b.dataset.top;
      if (!adjacent(value.top, value.front)) value.front = adjacent(value.top, old.top) ? old.top : COLOR_KEYS.find(c => adjacent(value.top, c));
    } else value.front = b.dataset.front;
    if (value.top === old.top && value.front === old.front) return;
    draw(); onChange({ ...value }, old);
  };
  draw();
  return { get: () => ({ ...value }), set(v) { value = { ...v }; draw(); } };
}
