/* maps: the colours. Every theme is a set of tones, light to dark, in the same steps as Android's Material You (0 is white,
   1000 is black), and themeFor() turns them into the page's CSS variables and the map's colours. 'system' uses the phone's own
   tones (Native.colors()); the rest are made here from a hue. To add a theme, add a line to THEMES. */
const THEMES = {
  system: { name: 'System' },
  violet: { name: 'Violet', hue: 292, c: 0.15 },
  blue: { name: 'Blue', hue: 255, c: 0.13 },
  teal: { name: 'Teal', hue: 195, c: 0.10 },
  green: { name: 'Green', hue: 150, c: 0.13 },
  amber: { name: 'Amber', hue: 75, c: 0.12 },
  rose: { name: 'Rose', hue: 5, c: 0.14 },
  mono: { name: 'Mono', hue: 0, c: 0 },
  gradient: { name: 'Gradient' },     // the original look: violet to orange, with a glow. Its page colours are the ones in maps.css
};
const STEPS = { 0: 100, 10: 99, 50: 95, 100: 90, 200: 80, 300: 70, 400: 60, 500: 50, 600: 40, 700: 30, 800: 20, 900: 10, 1000: 0 };     // step: lightness (L*)
const hexOf = (rgb) => `#${rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
const rgbOf = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const blend = (a, b, t) => { const y = rgbOf(b); return hexOf(rgbOf(a).map((v, i) => v + (y[i] - v) * t)); };     // t of the way from a to b
const clear = (h, a) => `rgba(${rgbOf(h).join(', ')}, ${a})`;
// one colour from lightness (L*), chroma and hue (OKLCH), with less chroma where the screen can't show that much
function tone(l, c, hue) {
  const y = l > 8 ? ((l + 16) / 116) ** 3 : l / 903.3; const L = Math.cbrt(y); const h = (hue * Math.PI) / 180;
  for (let k = c; ; k -= 0.005) {
    const a = Math.max(0, k) * Math.cos(h); const b = Math.max(0, k) * Math.sin(h);
    const p = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3; const q = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3; const r = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const o = [4.0767416621 * p - 3.3077115913 * q + 0.2309699292 * r, -1.2684380046 * p + 2.6097574011 * q - 0.3413193965 * r, -0.0041960863 * p - 0.7034186147 * q + 1.707614701 * r];
    if (k <= 0 || o.every((v) => v > -0.002 && v < 1.002)) return hexOf(o.map((v) => 255 * (v <= 0.0031308 ? 12.92 * Math.max(0, v) : 1.055 * v ** (1 / 2.4) - 0.055)));
  }
}
const ramp = (c, hue) => Object.fromEntries(Object.entries(STEPS).map(([k, l]) => [k, tone(l, c, hue)]));
const TONES = {};
// a1 the main colour, a3 one that stands out from it, n1 and n2 the greys, faintly tinted
function tonesOf(id, sys) {
  if (id === 'system') { if (sys && sys.a1) return sys; id = 'violet'; }
  const { hue, c } = THEMES[id]; if (!TONES[id]) TONES[id] = { a1: ramp(c, hue), a3: ramp(c && 0.13, hue + 75), n1: ramp(c && 0.016, hue), n2: ramp(c && 0.03, hue) };
  return TONES[id];
}
const GRADIENT = {
  dark: { bg: '#0f0c1d', halo: '#0f0c1d', label: '#f1edff', label2: '#d7d0f5', alts: '#6c6390', done: '#4a4566', tag: '#221c3d', tagEdge: 'rgba(183,156,255,.28)', arrow: '#3a1fb8', road: '#1d1838',
    lo: [15, 11, 32], span: [160, 140, 220], greens: 0.5, fixed: { background: '#0f0c1d', earth: '#130f26', water: '#08061a', buildings: '#120e25', railway: '#2a2150' } },
  light: { bg: '#e9eaf0', halo: '#ffffff', label: '#221a44', label2: '#3b3360', alts: '#9a93b8', done: '#a9a5bd', tag: '#ffffff', tagEdge: 'rgba(29,22,64,.10)', arrow: '#3a1fb8', road: '#ffffff',
    lo: [30, 20, 84], span: [216, 223, 170], greens: 0.55, fixed: { background: '#e4e1f2', water: '#b9acf0' } },
};
/* a theme's colours: { vars: CSS variables for the page, map: colours for the map's style and markers }. In lite the surfaces
   stay black (maps.css), so only the accents are set. */
function themeFor(id, dark, black, sys) {
  if (!THEMES[id]) id = 'system';
  if (id === 'gradient') return { vars: {}, map: GRADIENT[dark ? 'dark' : 'light'] };
  const { a1, a3, n1, n2 } = tonesOf(id, sys); const bg = dark ? blend(n1[900], '#000000', 0.4) : n1[50]; const solid = dark ? blend(n1[900], n1[800], 0.25) : n1[10];
  const accent = dark ? a1[200] : a1[600]; const none = '0 0 0 0 transparent';
  const vars = { '--accent': accent, '--k0': accent, '--go': accent, '--on-go': dark ? a1[800] : '#ffffff', '--track': dark ? a3[200] : a3[500], '--glow': none, '--go-shadow': none, '--haze': 'transparent', '--haze2': 'transparent' };
  if (!black) Object.assign(vars, { '--bg': bg, '--solid': solid, '--panel': clear(solid, 0.86), '--text': dark ? n1[100] : n1[900], '--muted': dark ? n2[300] : n2[700],
    '--ink': dark ? n1[100] : n1[900], '--on-ink': dark ? n1[900] : n1[10], '--line': clear(dark ? n2[200] : n2[900], dark ? 0.15 : 0.12), '--glass-edge': dark ? clear(n2[200], 0.16) : clear(n1[10], 0.95) });
  const lo = rgbOf(dark ? bg : n1[900]); const hi = rgbOf(dark ? blend(n2[300], a1[300], 0.35) : n1[10]);
  return { vars, map: dark
    ? { bg, halo: bg, label: n1[50], label2: n2[200], alts: n2[500], done: n2[700], tag: n1[800], tagEdge: clear(n2[200], 0.25), arrow: a1[700], road: n1[800], lo, span: hi.map((v, i) => v - lo[i]), greens: 0.5,
      fixed: { background: bg, earth: blend(n1[900], '#000000', 0.2), water: blend(blend(n1[900], a1[900], 0.4), '#000000', 0.55), buildings: blend(n1[900], '#000000', 0.1), railway: n2[800] } }
    : { bg, halo: '#ffffff', label: n1[900], label2: n2[700], alts: n2[400], done: n2[300], tag: '#ffffff', tagEdge: clear(n1[900], 0.1), arrow: a1[700], road: '#ffffff', lo, span: hi.map((v, i) => v - lo[i]), greens: 0.55,
      fixed: { background: n1[100], water: blend(n2[200], a1[200], 0.4) } } };
}
