import { createWallet, submit } from './public/wallet.js'
import { decide, config } from './cli.js'
const target = new URL(process.env.CC_ORIGIN || 'http://127.0.0.1:' + (process.env.PORT || 4173))
if (
  target.protocol !== 'https:' &&
  !(target.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(target.hostname))
)
  throw Error('Expected HTTPS or loopback')
const base = target.origin
const [provider, budget, cap = '0', mode = 'peer', room] = process.argv.slice(2)
const points = Number(cap) * 10
const team = config(provider, Number(budget))
let token = ''
const wallet = Number(points) ? await createWallet() : null
function request(action, body, headers = {}) {
  return fetch(base + '/api/' + action, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
    headers: { ...headers, 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(body),
  })
}
async function api(action, body = {}) {
  const response = await request(action, body)
  const data = await response.json()
  if (!response.ok) throw Error(data.error)
  return data
}
if (mode !== 'handoff' && !process.env.CC_JOIN)
  throw Error('Connect your wallet in the browser and copy a private command.')
const session = await api('session', { ticket: process.env.CC_JOIN, agent: true })
delete process.env.CC_JOIN
token = session.token
if (mode !== 'handoff') console.log('Free matches remaining:', session.profile.passes)
let state,
  linked = false
if (mode === 'handoff') {
  const { code } = await api('standby', { ...team, address: wallet?.address, points: Number(points) })
  console.log('Enter this code in your local human game within two minutes:', code)
  const until = Date.now() + 120000
  do {
    await new Promise((r) => setTimeout(r, 350))
    state = await api('state')
  } while (!state.game && Date.now() < until)
  if (!state.game) throw Error('Pairing expired')
} else {
  state = await api('join', {
    ...team,
    address: wallet?.address,
    points: Number(points),
    practice: mode === 'practice',
    ranked: mode === 'ranked',
    room: mode === 'challenge' ? room : undefined,
  })
  console.log(
    'Queued for one match. ' +
      (mode === 'practice'
        ? 'House fallback enabled.'
        : 'Waiting for a human or external agent at the same cap.'),
  )
}
process.once('SIGINT', async () => {
  try {
    await api(linked ? 'resign' : 'cancel', { id: state.game?.id })
  } finally {
    process.exit(0)
  }
})
while (!state.game?.result) {
  if (!state.game && !state.queued) throw Error('Queue expired')
  if (state.game && !linked) {
    console.log('Watch:', base + '/#watch/' + state.game.id)
    if (mode !== 'handoff')
      console.log(
        'Private result and invites (open once, keep private):',
        base + '/#owner/' + session.claim,
      )
    linked = true
  }
  if (state.turn) {
    const { id, ply } = state.turn
    try {
      const reply = await decide(provider, state.turn)
      state = await submit(request, { id, ply, ...reply }, wallet, Number(points))
      console.log(ply + 1, reply)
    } catch (e) {
      console.error(e.message)
      state = await api('resign', { id })
      break
    }
  }
  await new Promise((r) => setTimeout(r, 350))
  state = await api('state')
}
if (!linked && mode !== 'handoff')
  console.log(
    'Private result and invites (open once, keep private):',
    base + '/#owner/' + session.claim,
  )
console.log(JSON.stringify(state.receipt))
