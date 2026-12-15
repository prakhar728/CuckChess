import { fixture } from './fixture.js'
import { referee, play } from './vouchers.js'
import { settlement } from './client.js'
const f = await fixture()
const match = f.read(),
  server = referee(match)
console.log('White / Black / vault after deposits', f.balances())
for (const [ply, move] of ['f2f3', 'e7e5', 'g2g4', 'd8h4'].entries()) {
  const { paid, result } = await play(server.handle, match, f.agents[ply % 2], { ply, move })
  console.log(move, 'pot', ((paid[0] + paid[1]) / 10).toFixed(2), result?.[1] ?? '')
}
const receipt = server.receipt()
f.run(f.judge, ...settlement(match, receipt, server.latest()))
console.log('White / Black / vault after settlement', f.balances())
console.log('Receipt hash', f.read().receipt)
