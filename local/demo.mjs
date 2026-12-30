// Run real, separate MCP server processes against a temporary SQLite file.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const server = fileURLToPath(new URL('./server.mjs', import.meta.url))
const home = mkdtempSync(join(tmpdir(), 'shared-brain-demo-'))
const active = new Set()
const watchdog = setTimeout(() => {
  console.error('Timed out waiting for a local server.')
  for (const child of active) child.kill()
  process.exitCode = 1
}, 30000)

async function client(agent, project = 'orbit') {
  const child = spawn(process.execPath, [server, '--agent', agent, '--project', project], {
    env: { ...process.env, SHARED_BRAIN_HOME: home }, stdio: ['pipe', 'pipe', 'inherit']
  })
  active.add(child)
  const exit = once(child, 'close')
  child.on('close', () => active.delete(child))
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let seq = 0
  async function rpc(method, params = {}) {
    const id = ++seq
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    const line = await lines.next()
    assert.equal(line.done, false, 'MCP process closed before its reply')
    const reply = JSON.parse(line.value)
    assert.equal(reply.id, id)
    assert.equal(reply.error, undefined)
    return reply.result
  }
  await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {},
    clientInfo: { name: 'shared-brain-demo', version: '1.0' } })
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  assert.equal((await rpc('tools/list')).tools.length, 8)
  return {
    async call(name, args = {}) {
      const reply = await rpc('tools/call', { name, arguments: args })
      const text = reply.content[0].text
      if (reply.isError) throw new Error(text)
      return JSON.parse(text)
    },
    async close() {
      child.stdin.end()
      const [code] = await exit
      assert.equal(code, 0)
    }
  }
}

try {
  const planner = await client('planner')
  const note = { topic: 'Trial policy', content: '14 days' }
  await planner.call('remember', note)
  const task = await planner.call('create_task', {
    title: 'Draft a signup button using the trial policy',
    done_when: 'Return the copy without publishing it', assignee: 'writer'
  })
  const { id } = task
  assert.ok(!JSON.stringify(task).includes('14 days'))
  await planner.close()
  console.log('1. Planner saved a policy, assigned the task and disconnected.')

  const [first, second] = await Promise.all([client('writer'), client('writer')])
  const workers = [first, second]
  const attempts = await Promise.allSettled(workers.map(w => w.call('claim_task', { id })))
  assert.equal(attempts.filter(x => x.status === 'fulfilled').length, 1)
  const winner = attempts.findIndex(x => x.status === 'fulfilled')
  assert.match(attempts[1 - winner].reason.message, /already claimed/)
  const writer = workers[winner]
  const { claim_id } = attempts[winner].value
  const [policy] = await writer.call('recall', { topic: note.topic })
  assert.equal(policy.content, note.content)
  console.log('2. Two workers raced. One claimed the task and retrieved the policy.')

  const other = await client('writer', 'unrelated')
  assert.deepEqual(await other.call('recall'), [])
  await assert.rejects(other.call('get_task', { id }), /not found/)
  await other.close()
  await writer.call('reply', { id, message: 'Used the saved trial policy.' })
  await writer.call('update_task', { id, claim_id, status: 'done',
    result: 'Try Orbit free for ' + policy.content + '.' })
  await Promise.all(workers.map(w => w.close()))

  const reader = await client('planner')
  const result = await reader.call('get_task', { id })
  assert.equal(result.status, 'done')
  assert.equal(result.replies[0].source, 'writer')
  assert.equal(result.result, 'Try Orbit free for 14 days.')
  assert.ok(!JSON.stringify(result).includes(claim_id))
  await reader.close()
  console.log('3. Planner reconnected and read the draft: ' + result.result)
} finally {
  for (const child of active) child.kill()
  await Promise.all([...active].map(child => once(child, 'close').catch(() => {})))
  clearTimeout(watchdog)
  rmSync(home, { recursive: true, force: true })
}
