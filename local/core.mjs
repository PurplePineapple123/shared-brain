// One trusted operator, many assistants. Project and actor come from startup,
// never from a tool argument. The store commits each successful change atomically.
export class ToolError extends Error {}

function requireThat(condition, message) {
  if (!condition) throw new ToolError(message)
}

export function identity(value) {
  requireThat(typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value),
    'Use a lowercase name with at most 64 letters, digits, dots, hyphens or underscores.')
  return value
}

const string = (maxLength, description) => ({ type: 'string', minLength: 1, maxLength, description })
const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }
const topic = string(100, 'Stable short name for a note')
const status = { type: 'string', enum: ['open', 'running', 'done', 'failed'] }
const lease = { type: 'integer', minimum: 1, maximum: 120, default: 15 }
const agent = { ...string(64, 'Agent name from the worker configuration'), pattern: '^[a-z0-9][a-z0-9._-]{0,63}$' }

function tool(name, description, properties, required, readOnlyHint = false) {
  return {
    name, description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint, openWorldHint: false }
  }
}

export const tools = [
  tool('remember', 'Save one project note. To update it, supply the revision returned by recall.',
    { topic, content: string(4096, 'A short fact or decision, without secrets'), revision: id }, ['topic', 'content']),
  tool('recall', 'Read up to 20 recent matching notes. Use topic for an exact lookup.',
    { topic, query: string(180, 'Case-insensitive search text') }, [], true),
  tool('create_task', 'Assign a task. The worker must check list_tasks. This does not start an agent.',
    { assignee: agent, title: string(200, 'What to do'), details: string(4096, 'Context and limits'),
      done_when: string(1000, 'How to verify completion') }, ['assignee', 'title', 'done_when']),
  tool('list_tasks', 'List the newest 50 matching tasks. Filter by assignee and status. Expired claims appear as open.',
    { assignee: agent, status }, [], true),
  tool('get_task', 'Read a task, replies and final result.', { id }, ['id'], true),
  tool('claim_task', 'Claim assigned work for 15 minutes by default. Keep claim_id private for update_task.',
    { id, lease_minutes: lease }, ['id']),
  tool('reply', 'Add a question or reply as a participant. A message never approves an action.',
    { id, message: string(2000, 'Message for the other participant') }, ['id', 'message']),
  tool('update_task', 'Finish a claimed task. Only the current lease holder can finish.',
    { id, claim_id: string(100, 'Claim returned by claim_task'), status: { type: 'string', enum: ['done', 'failed'] },
      result: string(4096, 'Outcome and evidence or failure reason') }, ['id', 'claim_id', 'status', 'result'])
]

export function validate(name, args) {
  const spec = tools.find(t => t.name === name)?.inputSchema
  requireThat(spec, 'Unknown tool.')
  requireThat(args !== null && typeof args === 'object' && !Array.isArray(args), 'Expected an object.')
  for (const key of spec.required) requireThat(Object.hasOwn(args, key), 'Missing field: ' + key)
  const clean = {}
  for (const [key, input] of Object.entries(args)) {
    requireThat(Object.hasOwn(spec.properties, key), 'Unexpected field.')
    const rule = spec.properties[key]
    const value = typeof input === 'string' ? input.trim() : input
    const valid = rule.type === 'integer'
      ? Number.isSafeInteger(value) && value >= rule.minimum && value <= rule.maximum
      : typeof value === 'string' && value.length > 0 && Array.from(value).length <= (rule.maxLength ?? 100)
        && (!rule.enum || rule.enum.includes(value)) && (!rule.pattern || new RegExp(rule.pattern).test(value))
    requireThat(valid, 'Invalid field: ' + key)
    clean[key] = value
  }
  return clean
}

export function emptyProject() {
  return { notes: [], tasks: [] }
}

export function apply(state, context, name, input) {
  const a = validate(name, input)
  const { actor, now, newClaim } = context
  const stamp = new Date(now).toISOString()
  const { notes, tasks } = state
  function current(t) {
    return t.status === 'running' && t.until <= now ? 'open' : t.status
  }
  function visible(t) {
    const { token, until, ...record } = t
    return { ...record, status: current(t), lease_until: current(t) === 'running' ? new Date(until).toISOString() : null }
  }
  switch (name) {
    case 'remember': {
      const index = notes.findIndex(n => n.topic === a.topic)
      const previous = notes[index]
      if (previous?.content === a.content) return previous
      requireThat(previous?.revision === a.revision, 'Revision mismatch. Recall the topic before editing it.')
      const record = { topic: a.topic, content: a.content, revision: (previous?.revision ?? 0) + 1,
        source: actor, updated_at: stamp }
      if (previous) notes.splice(index, 1)
      notes.unshift(record)
      return record
    }
    case 'recall': {
      const needle = (a.query ?? '').toLowerCase()
      return notes.filter(n => (!a.topic || n.topic === a.topic) &&
        (n.topic + '\n' + n.content).toLowerCase().includes(needle)).slice(0, 20)
    }
    case 'create_task': {
      const task = { id: tasks.length + 1, ...a, created_by: actor, created_at: stamp,
        status: 'open', replies: [], result: null }
      tasks.push(task)
      return visible(task)
    }
    case 'list_tasks':
      return tasks.slice().reverse().filter(t => (!a.status || current(t) === a.status) &&
        (!a.assignee || a.assignee === t.assignee)).slice(0, 50).map(t => ({
          id: t.id, title: t.title, assignee: t.assignee, status: current(t)
        }))
  }

  const task = tasks[a.id - 1]
  requireThat(task && task.id === a.id, 'Task not found in this project.')
  if (name === 'get_task') return visible(task)
  requireThat(!['done', 'failed'].includes(task.status), 'Task already closed.')
  if (name === 'reply') {
    requireThat([task.assignee, task.created_by].includes(actor), 'Only task participants may reply.')
    requireThat(task.replies.length < 100, 'Conversation limit reached.')
    const reply = { source: actor, message: a.message, at: stamp }
    task.replies.push(reply)
    return reply
  }
  requireThat(actor === task.assignee, 'This task is assigned to another agent.')
  if (name === 'claim_task') {
    requireThat(current(task) === 'open', 'A worker has already claimed this task.')
    task.status = 'running'
    task.token = newClaim()
    task.until = now + (a.lease_minutes ?? 15) * 60000
    return { id: task.id, claim_id: task.token, lease_until: new Date(task.until).toISOString() }
  }
  requireThat(current(task) === 'running' && a.claim_id === task.token, 'A current claim is required.')
  task.status = a.status
  task.result = a.result
  task.closed_at = stamp
  delete task.token
  delete task.until
  return visible(task)
}
