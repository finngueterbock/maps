/* The arrow for the next turn: one curved line, bent as far as the turn itself, so a slight left, a right angle and a hairpin
   look different at a glance. RideService.java draws the same one for the notification: change both together. */
const PIN = 'M24 4a15 15 0 0 0-15 15c0 10.5 15 25 15 25s15-14.5 15-25a15 15 0 0 0-15-15Zm0 9.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11Z';
// how far a step turns, in degrees (right is positive), to the nearest 15 so it's tidy, and never so slight it looks straight
function bendOf(s) {
  if (s.kind !== 'turn') return 0; const a = Number.isFinite(s.a) ? s.a : ROT[s.mod] || 0; const k = a < 0 ? -1 : 1;
  return s.mod === 'uturn' ? 180 * k : k * Math.min(150, Math.max(30, Math.round(Math.abs(a) / 15) * 15));
}
// up from the bottom, round a curve of `a` degrees and off that way, fitted into a 48 by 48 box
function bend(a) {
  const A = (Math.abs(a) * Math.PI) / 180; const k = a < 0 ? -1 : 1; const pts = [[0, 0]]; let E = [0, -28]; let d = [0, -1];
  if (A) {
    const R = Math.max(8, Math.min(24, 11 / Math.tan(A / 2))); const y = A > 3 ? -18 : -12; const out = A > 3 ? 7 : 5;      // the wider the turn, the gentler the curve
    for (let i = 0; i <= 14; i++) { const t = (A * i) / 14; pts.push([k * R * (1 - Math.cos(t)), y - R * Math.sin(t)]); }
    d = [k * Math.sin(A), -Math.cos(A)]; const l = pts[pts.length - 1]; E = [l[0] + d[0] * out, l[1] + d[1] * out];
  }
  pts.push(E); const head = [[E[0] - d[1] * 9, E[1] + d[0] * 9], [E[0] + d[0] * 11, E[1] + d[1] * 11], [E[0] + d[1] * 9, E[1] - d[0] * 9]];
  const all = [...pts, ...head]; const xs = all.map((p) => p[0]); const ys = all.map((p) => p[1]); const [w, e, n, s] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const z = Math.min(1.25, 41 / Math.max(e - w, s - n)); const at = ([x, y]) => `${(24 + (x - (w + e) / 2) * z).toFixed(1)} ${(24 + (y - (n + s) / 2) * z).toFixed(1)}`;
  return { line: `M${pts.map(at).join('L')}`, head: `M${head.map(at).join('L')}Z`, width: 7 * z };
}
function drawBend(svg, s) {
  const pin = s.kind === 'arrive' || s.kind === 'stop'; const key = pin ? 'pin' : String(bendOf(s)); if (svg.dataset.k === key) return; svg.dataset.k = key;
  const [ln, hd] = svg.children; const b = pin ? { line: '', head: PIN } : bend(bendOf(s));
  ln.setAttribute('d', b.line); ln.setAttribute('stroke-width', b.width || 0); hd.setAttribute('d', b.head); hd.setAttribute('stroke-width', pin ? 0 : 3);
}
