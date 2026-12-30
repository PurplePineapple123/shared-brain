import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { apply, emptyProject, identity, tools, ToolError } from './core.mjs'

function checkPath(path, directory) {
  const stats = lstatSync(path, { throwIfNoEntry: false })
  if (!stats && !directory) return
  if (!stats || (directory ? !stats.isDirectory() : !stats.isFile()) ||
      (process.platform !== 'win32' && (stats.uid !== process.getuid() || (stats.mode & 0o077)))) {
    throw new Error('Unsafe data path. Use a private folder owned by your account.')
  }
}

export function openStore({ home, project, actor }) {
  identity(project)
  identity(actor)
  if (!isAbsolute(home)) throw new Error('SHARED_BRAIN_HOME must be an absolute path.')
  mkdirSync(home, { recursive: true, mode: 0o700 })
  checkPath(home, true)
  const file = join(home, 'brain.sqlite')
  checkPath(file, false)
  const db = new DatabaseSync(file, { timeout: 5000 })
  db.exec('CREATE TABLE IF NOT EXISTS projects (name TEXT PRIMARY KEY, payload TEXT NOT NULL)')
  const read = db.prepare('SELECT payload FROM projects WHERE name = ?')
  const save = db.prepare('INSERT INTO projects (name, payload) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET payload = excluded.payload')

  // A single snapshot per project keeps the starter inspectable and small.
  // Lock before reading a write transaction so only one worker can win a claim.
  return {
    call(name, args) {
      const readOnly = tools.find(t => t.name === name)?.annotations.readOnlyHint
      db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE')
      try {
        const row = read.get(project)
        const state = row ? JSON.parse(row.payload) : emptyProject()
        const result = apply(state, { actor, now: Date.now(), newClaim: randomUUID }, name, args)
        if (!readOnly) {
          const json = JSON.stringify(state)
          if (Buffer.byteLength(json) > 16 * 1024 * 1024) throw new ToolError('Project exceeds 16 MiB. Start a new project.')
          save.run(project, json)
        }
        db.exec('COMMIT')
        return result
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },
    close() { db.close() }
  }
}
