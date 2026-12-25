/* Settings: a short page of what's set, and the small sheets that change it. Each sheet also opens from where you'd want it:
   the look from the layers button, route options from the kind of route, voice and 3D from the trip bar while riding. */
const OPTS = { look: 'Map and colours', lite: 'Battery saver mode', routes: 'Route options', nav: 'While riding', learn: 'Learning', data: 'City and map data', server: 'Your own server', app: 'Help and updates' };
let optNow = '';
function openOpt(k) {
  optNow = k; $('opt-title').textContent = OPTS[k]; for (const s of document.querySelectorAll('#opt .opt-part')) s.hidden = s.id !== `opt-${k}`;
  fillOpts(); $('opt').hidden = false; log('open', { panel: `options ${k}` });
}
function closeOpt() { $('opt').hidden = true; optNow = ''; if (!$('settings').hidden) showSettings(); if (S.nav && navOpen()) navFill(); }
$('opt-x').onclick = closeOpt;
$('opt').onclick = (e) => { if (e.target === $('opt')) closeOpt(); };     // a tap outside the sheet
// every control as it's set now
function fillOpts() {
  for (const b of $('theme').children) b.classList.toggle('on', b.dataset.t === SET.theme); for (const b of $('lite').children) b.classList.toggle('on', b.dataset.v === liteSet());
  for (const k of ['voice', 'buzz', 'oneway', 'd3', 'streets', 'float']) $(k).checked = SET[k];
  $('lite-now').textContent = SAVER.on && SET.saver && !SET.lite ? (lite() ? "On, because your phone's battery saver is." : "Off until your phone's battery saver next comes on.") : ''; $('lite-now').hidden = !$('lite-now').textContent;
  fillMarks(); fillLearn(); srvShow(); showSegs(); showPals(); showCity(); showData(); showUpdSet();
}
// the page itself: each row with what it's set to
function showSettings() {
  fillOpts(); showPerms(); const list = (l) => { const t = l.filter(Boolean).join(', '); return t[0].toUpperCase() + t.slice(1); }; const d = dataNow(); const u = upd();
  const now = {
    look: `${{ auto: 'Auto', dark: 'Night', light: 'Day' }[SET.theme]}, ${THEMES[palette()].name}`,
    lite: SET.lite ? 'On' : !SET.saver ? 'Off' : !SAVER.on ? 'Same as phone' : lite() ? 'On, same as phone' : 'Off for now',
    routes: list([SET.hills === 'avoid' && 'fewer hills', { auto: 'lit after dark', on: 'always lit', off: 'lit or not' }[SET.night], !SET.oneway && 'no wrong way']),
    nav: list([SET.voice && 'voice', SET.buzz && 'buzz', SET.d3 && '3D', SET.float && 'floating'].concat(SET.voice || SET.buzz || SET.d3 || SET.float ? [] : ['plain'])),
    learn: !LEARN.on ? 'Off' : LEARN.n ? `${LEARN.n} ${LEARN.n === 1 ? 'ride' : 'rides'}` : 'On',
    data: d.wifi ? 'Waiting for Wi-Fi' : d.busy ? 'Downloading…' : d.ready || d.newer ? 'Update' : d.have ? REGION.name : 'Download',
    server: srvState(), app: u && u.latest > u.have ? 'Update' : u ? `Build ${u.have}` : '',
  };
  for (const b of document.querySelectorAll('#settings [data-opt]')) { const v = b.querySelector('em'); v.textContent = now[b.dataset.opt]; v.classList.toggle('new', now[b.dataset.opt] === 'Update'); }
}
$('gear').onclick = () => { showSettings(); $('settings').hidden = false; log('open', { panel: 'settings' }); };
for (const b of document.querySelectorAll('[data-opt]')) b.onclick = () => openOpt(b.dataset.opt);

/* ---------- battery saver mode (`lite` in the code): on, off, or along with the phone's own ---------- */
const liteSet = () => (SET.lite ? 'on' : SET.saver ? 'auto' : 'off');
for (const b of $('lite').children) b.onclick = () => { SET.lite = b.dataset.v === 'on'; SET.saver = b.dataset.v !== 'off'; saverSkip(false); save(); log('setting', { lite: b.dataset.v }); liteNow(); fillOpts(); };
// the phone's battery saver came on and brought ours with it: say so once, with the way out
function saverTold() {
  if (!lite() || SET.lite || localStorage.getItem('maps.saver') === 'told') return; localStorage.setItem('maps.saver', 'told');
  toast('Battery saver mode is on, like your phone', 7000, 'Turn off', () => { liteOff(); liteNow(); });
}
