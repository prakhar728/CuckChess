// Shared by the lobby client, CLI and Devnet table. Times are milliseconds.
// An active turn gets a safety check for a resignation or a different tab.
// Waiting clients check promptly, then ease off while the other player thinks.
export function waitDelay(misses) {
  return [900, 1350, 1900][misses] ?? 2000
}
export function retryDelay(failures, random = Math.random) {
  return Math.round(Math.min(30000, 1200 * 2 ** Math.min(failures - 1, 5)) * (0.85 + random() * 0.3))
}
export function nextCheck(s, misses, { hidden = false, push = false, now = Date.now() } = {}) {
  const g = s?.game
  if (g?.result) return null
  // A waiting seat expires after 10s, including while waiting for a CLI handoff.
  if (!g) return hidden ? 4000 : push ? 3500 : Math.min(2750, 850 + misses * 450)
  if (hidden) return 15000
  const turn = g.p.t
  const builtIn = !g.manual[turn] && g.teams[turn].bot !== 3
  const normal = push
    ? 12000
    : builtIn
      ? Math.min(1200, Math.max(180, s.botIn ?? 960))
      : s.turn
        ? 12000
        : waitDelay(misses)
  if (!s.deadline) return normal
  const remaining = s.deadline - now
  if (remaining <= 0) return Math.min(1000, normal)
  return Math.max(200, Math.min(remaining + 60, remaining < 5000 && !s.turn ? 750 : normal))
}
