import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { openStore } from './store.mjs'
import { runStdio, session } from './protocol.mjs'

process.umask(0o077)
const { values: { agent: actor, project } } = parseArgs({
  options: { agent: { type: 'string' }, project: { type: 'string' } }
})
if (!actor || !project) {
  console.error('Usage: node local/server.mjs --agent planner --project orbit')
  process.exit(1)
}
const home = process.env.SHARED_BRAIN_HOME ?? join(homedir(), '.shared-brain-local')
const store = openStore({ home, actor, project })
try {
  await runStdio(session({ actor, project, call: store.call }))
} finally {
  store.close()
}
