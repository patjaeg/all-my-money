// No dependencies, so the tests can load it.
// Keeps the last good rows for the parts of a wallet that failed this time. failed holds row keys, or key prefixes
// ending in ':' ('hl:' is all of Hyperliquid). Fresh rows always win.
function carryForward(prev, fresh, failed, lastAt, hadFullRead) {
  const hit = (h) => failed.some((f) => (f.endsWith(':') ? String(h.key || '').startsWith(f) : h.key === f));
  const freshKeys = new Set(fresh.map((h) => h.key));
  const clean = fresh.map(({ stale, staleAt, ...h }) => h);
  const carried = prev.filter((h) => h.key && hit(h) && !freshKeys.has(h.key)).map((h) => ({ ...h, stale: true, staleAt: h.staleAt || lastAt || Date.now() }));
  const covered = (f) => carried.some((h) => (f.endsWith(':') ? String(h.key).startsWith(f) : h.key === f));
  const unknown = failed.some((f) => !covered(f)) && !hadFullRead;
  return { holdings: [...clean, ...carried], carried, unknown };
}

module.exports = { carryForward };
