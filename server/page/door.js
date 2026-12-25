/* A browser that hasn't been let in yet. It shows a code for a phone that's already connected to scan and say yes to; or you can
   type one made on the server. Being let in is a cookie this script can't read. */
const $ = (id) => document.getElementById(id);
const code64 = (t) => btoa(t).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function digits(t) { const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))); return String(((h[0] << 16) | (h[1] << 8) | h[2]) % 10000).padStart(4, '0'); }
function draw(text) {
  const q = qrcode(0, 'L'); q.addData(text); q.make(); const n = q.getModuleCount(); let d = ''; for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + 2} ${r + 2}h1v1h-1z`;
  const NS = 'http://www.w3.org/2000/svg'; const s = document.createElementNS(NS, 'svg'); s.setAttribute('viewBox', `0 0 ${n + 4} ${n + 4}`); s.setAttribute('shape-rendering', 'crispEdges'); const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); s.append(p); $('qr').replaceChildren(s);
}
function over(t) { $('qr').replaceChildren(); $('num').textContent = ''; $('say').textContent = t; $('again').hidden = false; }
async function ask() {
  $('again').hidden = true; let s; try { const r = await fetch('/v1/screen', { method: 'POST' }); if (!r.ok) throw new Error(r.status); s = await r.json(); } catch { over("Couldn't make a code."); return; }
  draw(`${location.origin}/go#d=${code64(location.host)}.${s.id}`); $('num').textContent = await digits(s.id); const till = Date.now() + s.life;
  while (Date.now() < till) {
    let r; try { r = await fetch(`/v1/screen/${s.id}`, { headers: { 'X-Take': s.take }, cache: 'no-store' }); } catch { await new Promise((ok) => setTimeout(ok, 2000)); continue; }
    if (r.status === 200) { location.replace('/'); return; } if (r.status !== 204) break; await new Promise((ok) => setTimeout(ok, 300));
  }
  over('That code ran out.');
}
$('again').onclick = () => location.reload();
$('typed').onsubmit = async (e) => { e.preventDefault(); const r = await fetch('/v1/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: $('code').value, screen: true }) }).catch(() => null); if (r && r.ok) location.replace('/'); else { $('code').value = ''; $('code').placeholder = r && r.status === 429 ? 'Wait ten minutes' : 'Expired or used'; } };
ask();
