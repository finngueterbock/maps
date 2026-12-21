/* maps: put everything where it ends up before the first paint, from what the last visit left: the screen's insets (status
   bar, gesture bar), the dock's height, day or night and the theme. Without these the bar starts at the very bottom and jumps up. */
(function () {
  const d = document.documentElement; const ls = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  d.classList.add('boot');
  const i = ls('maps.insets'); if (i) { d.style.setProperty('--top', `${i.top}px`); d.style.setProperty('--bottom', `${i.bottom}px`); window.bootInsets = true; }
  const k = ls('maps.dock'); if (k) d.style.setProperty('--dock', `${k}px`);
  const v = ls('maps.vars'); if (v) { for (const n of Object.keys(v)) d.style.setProperty(n, v[n]); window.bootVars = Object.keys(v); }
  const t = ls('maps.look'); if (t) { d.dataset.theme = t === 'light' ? 'light' : 'dark'; if (t === 'lite') d.classList.add('lite'); const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = t === 'lite' ? '#000000' : (v && v['--bg']) || (t === 'dark' ? '#0f0c1d' : '#e9eaf0'); }
}());
