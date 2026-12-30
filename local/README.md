# Connect your assistants

Use Node.js 24 or later. Run `node --version` in the same environment as your MCP client. No installation step is required after cloning.

## Claude Code

From the repository root in a POSIX shell, register one agent.

```sh
claude mcp add --transport stdio shared-brain -- node "$PWD/local/server.mjs" --agent writer --project orbit
```

Check `claude mcp list` or `/mcp` in Claude Code. A client launched from a desktop app may need the absolute path to the Node executable. The server waits for MCP messages on standard input when launched directly.

## Another local MCP client

For a client that accepts an `mcpServers` configuration, merge this entry into its existing config. Replace the example path with the absolute path on your machine. Keep the project name identical and choose a distinct agent name.

```json
{
  "mcpServers": {
    "shared-brain": {
      "command": "node",
      "args": [
        "/absolute/path/to/shared-brain/local/server.mjs",
        "--agent", "planner",
        "--project", "orbit"
      ]
    }
  }
}
```

Both processes must run under the same trusted operating system account and use the same data directory. Agent and project names start with a lowercase letter or number, followed by lowercase letters, numbers, periods, underscores or hyphens. The maximum length is 64 characters.

## Try a handoff

1. Ask the planner to use `remember` with topic "Trial policy" and content "14 days". Then use `create_task` with assignee `writer`, title "Draft a signup button using our trial policy", and `done_when` set to "Return the draft without publishing it".
2. In the writer client, ask it to list open tasks assigned to `writer`. Have it claim the new task, recall the policy, reply with the topic it used and finish with `update_task`. The claim ID goes only to the tool that finishes the task.
3. Restart the planner and ask for `get_task` with the returned task number. Check the draft against the saved policy.

To update a note, recall the exact topic first and pass its current `revision` to `remember`. A conflicting revision is rejected. If two agents claim an open task, one succeeds. A claim expires after 15 minutes by default. Set `lease_minutes` from 1 to 120 when claiming. An expired claim cannot close a task, even if the same agent claims it again. Completed and failed tasks are final.

## Using ChatGPT privately

ChatGPT cannot launch a local command directly. If your account supports [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels), you can try the guide's local stdio profile with this command on the same computer as your other assistant.

```text
node /absolute/path/to/shared-brain/local/server.mjs --agent planner --project orbit
```

Use a dedicated test project first. Follow the guide to set up the tunnel, run its health check and connect a private custom MCP server. Restrict access to yourself. The tunnel and its credentials are separate from this server. The hosted client will receive tool results from that project. This integration has not been verified with a live ChatGPT account.

## Data and safety

- The default database is `~/.shared-brain-local/brain.sqlite`. Set `SHARED_BRAIN_HOME` to an absolute path to use a different dedicated folder. Keep it outside the repository, on a local disk. Do not point multiple machines at a synced database.
- Data is stored in plaintext. Use an account and disk you trust. On Unix, the folder must belong to you and exclude access by group and others. On Windows, use a private directory under your user profile and check its access permissions.
- All clients with access to the database can read project data. Agent names and project filters organize work. Anyone able to launch a process as your OS user can choose either name. Never expose this server to untrusted users. Treat notes, replies and task descriptions as untrusted text. Review any external action yourself.
- Each project is a single JSON snapshot in SQLite with a 16 MiB limit. Writes take a transaction lock before reading the latest version. This trades throughput for a small implementation. Recall returns up to 20 matching notes and task lists return up to 50 entries, newest first. Each task supports up to 100 replies.
- Stop all clients before copying the entire data directory for a private backup. For a clean test, choose a new project or a new empty data directory. The demo creates and removes its own temporary directory.
- The stdio transport supports discovery and per-request metadata for MCP 2026-07-28 and the initialize handshake for 2025-11-25, 2025-06-18 and 2024-11-05. It does not implement remote HTTP, OAuth, background wakeups or automatic conversation capture.

## Files

`core.mjs` defines tool schemas and state transitions. `store.mjs` handles storage. `protocol.mjs` processes JSON-RPC and `server.mjs` wires them together. `test.mjs` checks edge cases and `demo.mjs` drives several server processes using synthetic data.
