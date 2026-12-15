export function resultStats(g, side) {
  const mine = side === 0 || side === 1
  const winner = g.result[0],
    moves = g.history.filter((_, i) => !mine || i % 2 === side)
  const hands = moves.filter((x) => x.human).length,
    delegated = moves.length - hands
  const pct = moves.length ? Math.round((delegated * 100) / moves.length) : 0
  const result =
    winner === -1
      ? 'Draw'
      : mine
        ? winner === side
          ? 'Victory'
          : 'Defeat'
        : winner
          ? 'Black wins'
          : 'White wins'
  const tokens = mine ? g.spent[side] : g.spent[0] + g.spent[1]
  const label = (i) =>
    g.manual[i]
      ? 'Human'
      : { codex: 'Codex', claude: 'Claude', custom: 'Custom', demo: 'Demo' }[g.teams[i].provider] ||
        ['Blitz', 'Oracle', 'Glitch'][g.teams[i].bot]
  const matchup = label(0) + ' vs ' + label(1)
  return { mine, hands, delegated, pct, result, tokens, matchup }
}
export function shareText(g, side, invite = '') {
  const s = resultStats(g, side)
  const count = s.hands === 1 ? '1 move' : s.hands + ' moves'
  const line = !s.mine
    ? s.matchup + ' on CuckChess.'
    : s.delegated === 0
      ? 'I played ' + count + ' myself on CuckChess.'
      : s.hands
        ? 'I made ' + count + ' on CuckChess. My agent made ' + s.delegated + '.'
        : s.result === 'Victory'
          ? 'I won a chess game without making a single move. #CuckChess'
          : 'I delegated all ' + s.delegated + ' moves on CuckChess. Management is hard.'
  return (
    line +
    '\n' +
    (s.mine ? s.matchup + ' · Cuck Index ' + s.pct + '%\n' : '') +
    s.result +
    ' · ' +
    g.result[1] +
    (s.tokens ? ' · ' + s.tokens.toLocaleString('en-US') + ' reported tokens' : '') +
    (invite ? '\n5 free matches. Finish one, we both get +1. ' + invite : '')
  )
}
