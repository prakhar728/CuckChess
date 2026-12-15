import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { orders, choose, position, legal, uci } from './public/game.js'

export function parseReply(provider, text, allowed) {
  let msg, usage
  if (provider === 'codex') {
    const events = text
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((s) => JSON.parse(s))
    msg = events.findLast((e) => e.type === 'item.completed' && e.item?.type === 'agent_message')?.item
      .text
    usage = events.findLast((e) => e.type === 'turn.completed')?.usage
  } else {
    const r = JSON.parse(text)
    if (r.is_error) throw Error('Claude returned an error')
    msg = r.result
    usage = r.usage
  }
  const move = msg?.trim().toLowerCase().replace(/^`|`$/g, '')
  const fields = [usage?.input_tokens, usage?.output_tokens]
  if (provider === 'claude')
    fields.push(usage?.cache_creation_input_tokens ?? 0, usage?.cache_read_input_tokens ?? 0)
  if (!fields.every((n) => Number.isSafeInteger(n) && n >= 0)) throw Error('Missing token count')
  const tokens = fields.reduce((a, b) => a + b, 0)
  if (!tokens || !allowed.includes(move)) throw Error('Invalid reply or token count')
  return { move, tokens }
}
export async function decide(provider, turn) {
  if (provider === 'demo') {
    const p = position(turn.fen)
    return { move: uci(choose(p, legal(p), 1, turn.order, turn.reconsider)), tokens: 0 }
  }
  if (!['codex', 'claude'].includes(provider)) throw Error('Expected codex, claude or demo')
  const prompt =
    'You play one move of standard chess. Win by mate. Play strong moves. ' +
    orders[turn.order] +
    '. No tools. Output ONLY a lowercase UCI move from the legal list. FEN: ' +
    turn.fen +
    ' Legal: ' +
    turn.legal.join(' ')
  const args =
    provider === 'codex'
      ? [
          'exec',
          '--json',
          '--ephemeral',
          '--sandbox',
          'read-only',
          '--ignore-user-config',
          '--skip-git-repo-check',
          '-',
        ]
      : [
          '-p',
          '--output-format',
          'json',
          '--tools',
          '',
          '--restricted',
          '--strict-mcp-config',
          '--no-session-persistence',
          '--disable-slash-commands',
        ]
  const cwd = await mkdtemp(join(tmpdir(), 'cuckchess-'))
  try {
    const text = await new Promise((resolve, reject) => {
      const child = execFile(
        provider,
        args,
        { cwd, timeout: 80000, killSignal: 'SIGKILL', maxBuffer: 4194304 },
        (e, out) =>
          e
            ? reject(
                Error(
                  provider + ' failed (' + (e.code ?? e.signal) + '). Check CLI version and login.',
                ),
              )
            : resolve(out),
      )
      child.stdin.on('error', () => {})
      child.stdin.end(prompt + '\n')
    })
    return parseReply(provider, text, turn.legal)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}
export function config(provider, budget) {
  if (
    !['claude', 'codex', 'demo'].includes(provider) ||
    !Number.isSafeInteger(budget) ||
    budget < 1 ||
    budget > 10000000
  )
    throw Error('Provide a provider and a positive whole-token allowance up to 10000000')
  return { bot: 3, provider, budget, order: 0, source: 'external' }
}
