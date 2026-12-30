import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, emptyProject, identity } from './core.mjs'
import { session, runStdio } from './protocol.mjs'

function setup() {
  const state = emptyProject()
  let count = 0
  const as = (actor, now = 0) => (name, input = {}) =>
    apply(state, { actor, now, newClaim: () => 'test-' + (++count) }, name, input)
  const planner = as('planner')
  const { id } = planner('create_task', { assignee: 'writer', title: 'Draft', done_when: 'Return text' })
  return { id, as, planner, worker: as('writer') }
}

test('identity and project are fixed, malformed or surplus fields fail', () => {
  const { planner } = setup()
  for (const value of ['..', 'A/B', 'foo bar', '', undefined]) assert.throws(() => identity(value))
  for (const args of [{ project: 'other' }, { source: 'owner' }, { actor: 'owner' }, { query: ' ' },
    { query: 7 }, JSON.parse('{"__proto__":{}}')]) assert.throws(() => planner('recall', args))
  for (const id of [-1, 0, 2, 1.1, '1', null]) assert.throws(() => planner('get_task', { id }))
  assert.throws(() => planner('create_task', { title: 'no assignee' }))
  assert.throws(() => planner('remember', { topic: 'test', content: 'x'.repeat(4097) }))
})

test('notes are idempotent and guarded by revisions', () => {
  const { planner, worker } = setup()
  const note = { topic: 'Pricing', content: 'Original' }
  assert.equal(planner('remember', note).revision, 1)
  assert.equal(worker('remember', note).revision, 1)
  const edited = { ...note, content: 'Updated' }
  assert.throws(() => worker('remember', edited))
  assert.equal(worker('remember', { ...edited, revision: 1 }).revision, 2)
  assert.throws(() => planner('remember', { ...note, revision: 1 }))
  assert.equal(planner('recall', { query: 'UPDATED' })[0].source, 'writer')
  assert.deepEqual(worker('recall', { query: 'original' }), [])
})

test('only the assigned worker holding a current claim can finish', () => {
  const { id, planner, worker, as } = setup()
  assert.throws(() => planner('claim_task', { id }))
  assert.throws(() => worker('claim_task', { id, lease_minutes: 0 }))
  assert.throws(() => as('observer')('reply', { id, message: 'hello' }))
  const claim = worker('claim_task', { id, lease_minutes: 1 })
  const update = { id, claim_id: claim.claim_id, status: 'done', result: 'Draft' }
  assert.throws(() => planner('update_task', update))
  assert.throws(() => worker('claim_task', { id }))
  assert.throws(() => worker('update_task', { ...update, claim_id: 'wrong' }))
  assert.equal(as('writer', 59999)('get_task', { id }).status, 'running')
  const later = as('writer', 60000)
  assert.equal(later('list_tasks', { assignee: 'writer', status: 'open' }).length, 1)
  assert.throws(() => later('update_task', update))
  const next = later('claim_task', { id })
  assert.throws(() => later('update_task', update))
  later('reply', { id, message: 'Which format?' })
  planner('reply', { id, message: 'Plain text' })
  assert.equal(later('get_task', { id }).replies.length, 2)
  const final = { ...update, claim_id: next.claim_id, status: 'failed', result: 'File missing' }
  assert.equal(later('update_task', final).status, 'failed')
  assert.throws(() => later('update_task', final))
  assert.throws(() => later('claim_task', { id }))
  assert.throws(() => planner('reply', { id, message: 'late' }))
})

const init = { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'qa', version: '1' } }
test('MCP startup, notifications, error boundaries and tool schema discovery', () => {
  const { planner } = setup()
  const d = session({ actor: 'planner', project: 'orbit', call: planner })
  const rpc = (method, params = {}) => d({ jsonrpc: '2.0', method, params, id: 'a' })
  assert.equal(rpc('server/discover').error.code, -32602)
  assert.equal(rpc('tools/list').error.code, -32002)
  assert.equal(rpc('initialize', {}).error.code, -32602)
  assert.equal(rpc('initialize', { ...init, protocolVersion: 'future' }).result.protocolVersion, init.protocolVersion)
  assert.equal(d({ jsonrpc: '2.0', method: 'notifications/initialized' }), undefined)
  assert.equal(rpc('tools/list').result.tools.length, 8)
  assert.equal(rpc('tools/call', { name: 'absent' }).error.code, -32602)
  assert.equal(rpc('tools/call', { name: 'get_task' }).result.isError, true)
  assert.equal(rpc('tools/call', { name: 'recall' }).result.content[0].text, '[]')
  assert.equal(rpc('ping').id, 'a')
})

test('stdio handles fragmented input, malformed frames, oversized input and final EOF', async () => {
  const responses = []
  const output = { write(text, done) { responses.push(JSON.parse(text)); done() } }
  const ping = JSON.stringify({ jsonrpc: '2.0', method: 'ping', id: 0 })
  const chunks = [Buffer.from('!\n' + ping.slice(0, 3)), Buffer.from(ping.slice(3) + '\r\n'),
    Buffer.alloc(1048577, 97), Buffer.from('\n' + ping)]
  await runStdio(session({}), chunks, output)
  assert.deepEqual(responses.map(r => r.error?.code ?? r.id), [-32700, 0, -32600, 0])
})

test('modern clients can discover and call tools without an initialize handshake', () => {
  const { planner } = setup()
  const d = session({ actor: 'planner', project: 'orbit', call: planner })
  const rpc = (method, params) => d({ jsonrpc: '2.0', id: 4, method, params })
  const version = 'io.modelcontextprotocol/protocolVersion'
  const caps = 'io.modelcontextprotocol/clientCapabilities'
  const _meta = { [version]: '2026-07-28', [caps]: {} }
  assert.equal(rpc('tools/list', { _meta }).result.resultType, 'complete')
  const found = rpc('server/discover', { _meta }).result
  assert.equal(found.supportedVersions[0], _meta[version])
  assert.equal(rpc('tools/call', { _meta, name: 'recall' }).result.content[0].text, '[]')
  assert.equal(rpc('tools/list', { _meta: { [version]: _meta[version] } }).error.code, -32602)
  assert.equal(rpc('tools/list', { _meta: { ..._meta, [version]: 'future' } }).error.code, -32022)
  assert.equal(rpc('tools/list', {}).error.code, -32002)
})

test('only supported handshake versions are negotiated', () => {
  for (const version of ['2025-03-26', '2025-06-18', '2025-11-25']) {
    const d = session({ actor: 'planner', project: 'orbit' })
    const { result } = d({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { ...init, protocolVersion: version } })
    assert.deepEqual(result.capabilities, { tools: {} })
    assert.equal(result.protocolVersion, version === '2025-03-26' ? '2025-11-25' : version)
  }
})

test('schema lengths count Unicode code points', () => {
  const { planner } = setup()
  const topic = '🪐'.repeat(100)
  planner('remember', { topic, content: 'One hundred planets' })
  assert.equal(planner('recall', { topic }).length, 1)
  assert.throws(() => planner('recall', { topic: topic + 'x' }))
})
