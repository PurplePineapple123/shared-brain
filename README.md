# Shared Brain

Give your AI assistants a shared memory and a place to hand off work.

Tell one assistant that your trial lasts 14 days. Ask a second assistant to draft the signup button, without repeating the number. Come back to the first and read the finished draft.

## Run it in a minute

The local starter needs Git and Node.js 24 or newer. It uses the SQLite built into Node. There are no packages to install and no account or API key required.

```sh
git clone https://github.com/PurplePineapple123/shared-brain.git
cd shared-brain
node local/demo.mjs
```

The demo launches real server processes with scripted clients. Two workers compete for the same task. One wins, retrieves the policy and returns **Try Orbit free for 14 days.** The planner restarts and reads the saved result. The demo uses a temporary database and removes it when it finishes.

## Connect two assistants

[Set up your clients](local/README.md) to launch the same MCP server with different agent names and the same project. Each process reads and writes one local database.

| What you want | MCP tools |
| --- | --- |
| Share decisions and find them later | `remember`, `recall` |
| Hand off work and check progress | `create_task`, `list_tasks`, `get_task` |
| Reserve a task and return the result | `claim_task`, `reply`, `update_task` |

**Scope**  
This starter is for one person using trusted tools on one machine. It speaks MCP over standard input and output. It never opens a network port, runs a model, sends messages externally or starts another agent. Ask the second assistant to check its tasks. The client decides when to call each tool.

## Contribute

To reproduce a problem, use a fresh project with fictional notes. Include the Node version, operating system and the smallest failing example. Keep private notes, credentials, database files and logs out of issues and pull requests.

```sh
node --test local/test.mjs
node local/demo.mjs
```

Contributions should include a regression test. See the [local guide](local/README.md) for storage limits, client setup and the trust model.

[MIT license](LICENSE)
