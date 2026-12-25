/* Where a code lands when the phone opens it in a browser instead of the app: one tap hands it over. What's in the code is after
   the # in the address, so the site never sees it. */
const code = location.hash.slice(1);
if (/^[srpd]=[\w.-]+$/.test(code)) { const a = document.getElementById('open'); a.href = `maps-app://link?${code}`; a.hidden = !/Android/i.test(navigator.userAgent); if (a.hidden) document.getElementById('say').textContent = 'Scan this with your phone, not your computer.'; }
else document.getElementById('say').textContent = 'No code found. Scan it again.';
