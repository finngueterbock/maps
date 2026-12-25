"""What's changed in your route pack since the one your devices downloaded, as one small file. For when you relearn costs often (each
night, say) but don't want phones fetching the whole map every time: publish the map now and then (publish.py), and this in between.

    python server/learned.py published/london-pack.json newer/pack.json feed/learned-london.bin

Needs numpy. Both packs must come from the same street network (the same edges, in the same order); if they don't, the old file is
taken away and nothing's written: publish the new map instead. It's a blob like the packs (docs/data-format.md):
  header  for: the stamp of the pack it goes on, edges, shapes
  edge (i4), day, dark (f2)   edges whose cost has changed, and what it is now
  been (i4)                   street pieces been down since"""
import gzip, json, os, sys
from pathlib import Path
import numpy as np


def load(info):
    """The route pack listed in a pack.json. Its pieces are beside it, with the same thing in front of their names (london-) if there is one."""
    info = Path(info); r = json.loads(info.read_text())['route']; front = info.name[:-len('pack.json')]
    raw = gzip.decompress(b''.join((info.parent / (front + f)).read_bytes() for f in r['files'])); n = int.from_bytes(raw[:4], 'little'); head = json.loads(raw[4:4 + n])
    return head, {name: np.frombuffer(raw, dt, count, 4 + n + off) for name, dt, off, count in head['arrays']}


def blob(head, arrays):
    out = []; off = 0; meta = []
    for name, a in arrays: b = np.ascontiguousarray(a).tobytes(); meta.append([name, a.dtype.str, off, int(a.size)]); b += b'\0' * (-len(b) % 8); out.append(b); off += len(b)
    h = json.dumps(dict(head, arrays=meta), separators=(',', ':')).encode(); h += b' ' * ((-len(h) - 4) % 8); return len(h).to_bytes(4, 'little') + h + b''.join(out)


def main(was, now, out):
    (h, A), (g, B) = load(was), load(now); out = Path(out)
    if h['edges'] != g['edges'] or not all(np.array_equal(A[k], B[k]) for k in ('v', 'shape', 'ptr')): out.unlink(missing_ok=True); print('learned: another street network, publish the map'); return 1
    if h['stamp'] == g['stamp']: out.unlink(missing_ok=True); print('learned: nothing since the map'); return 0
    e = np.flatnonzero((A['day'].view('<u2') != B['day'].view('<u2')) | (A['dark'].view('<u2') != B['dark'].view('<u2'))).astype('<i4')
    new = np.unique(A['shape'][((A['bits'] & 128) != 0) & ((B['bits'] & 128) == 0)]).astype('<i4') if (B['bits'] & 128).any() else np.empty(0, '<i4')
    z = gzip.compress(blob(dict(kind='learned', stamp=g['stamp'], edges=h['edges'], shapes=h['shapes'], **{'for': h['stamp']}), [('edge', e), ('day', B['day'][e]), ('dark', B['dark'][e]), ('been', new)]), 6)
    tmp = out.with_name('.' + out.name); tmp.write_bytes(z); os.chmod(tmp, 0o600); os.replace(tmp, out); print(f'learned: {len(e)} edges and {len(new)} streets since {h["stamp"]}, {len(z) / 1e6:.2f} MB'); return 0


if __name__ == '__main__':
    if len(sys.argv) != 4: sys.exit(__doc__)
    sys.exit(main(*sys.argv[1:]))
