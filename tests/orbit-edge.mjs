import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'

export const deal = { id: 'deal-42', title: 'Harbour supply agreement', value_cents: 4_860_025,
  expected_close_at: '2026-12-07T00:00:00Z', products: ['Supply, installation', 'Support'] }

export async function orbitFixture() {
  const credential = randomUUID()
  let revoked = false
  const reads = []
  const server = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost')
    const fields = (searchParams.get('fields') ?? '').split(',')
    reads.push({ pathname, fields })
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (revoked || req.headers.authorization !== 'Bearer ' + credential) return json(401, { error: 'Credential is invalid' })
    if (req.method !== 'GET' || fields.some(name => !Object.hasOwn(deal, name))) return json(400, { error: 'Invalid request' })
    const selected = { id: deal.id, ...Object.fromEntries(fields.map(name => [name, deal[name]])) }
    if (pathname === '/api/rest/v1/deals') return json(200, { deals: [selected] })
    if (pathname === '/api/rest/v1/deals/' + deal.id) return json(200, { deal: selected })
    return json(403, { error: 'Deal is outside the credential scope' })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    bindings: { ORBIT_ORIGIN: origin, ORBIT_ACCESS_TOKEN: credential },
    networkEdge: request => new URL(request.url).origin === origin
      ? fetch(request.url, { method: request.method, headers: Object.fromEntries(request.headers), redirect: 'manual' })
      : undefined,
    reads,
    revoke: () => { revoked = true },
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  }
}
