# tldraw Remote MCP Capability

ATAX includes **tldraw** (`slug: tldraw`) as a built-in capability backed by the remote tldraw MCP server:

- **Server Name:** `tldraw`
- **Server URL:** `https://mcp.tldraw.com/mcp`
- **Transport:** Streamable HTTP (`streamable-http`)
- **Authentication:** OAuth sign-in in the client

## Client Setup

### Claude Code CLI

```bash
claude mcp add --transport http tldraw https://mcp.tldraw.com/mcp
```

Then run `/mcp` in Claude Code, pick `tldraw`, and sign in.

### Claude Desktop

1. Open **Customize**, then **Connectors**, and choose **Add custom connector**.
2. Name it `tldraw` and use this URL:
   ```text
   https://mcp.tldraw.com/mcp
   ```
3. Connect it and sign in.

### Claude Web

1. Open **Customize**, then **Connectors**, and choose **Add custom connector**.
2. Name it `tldraw` and use this URL:
   ```text
   https://mcp.tldraw.com/mcp
   ```
3. Connect it and sign in.

### Codex CLI

```bash
codex mcp add tldraw --url https://mcp.tldraw.com/mcp
codex mcp login tldraw
```

### ChatGPT Desktop

Use the ChatGPT plugin.

To use the MCP server directly instead:
1. Turn on **Developer mode** in settings (requires a paid plan).
2. Create a new connector named `tldraw`, choose **OAuth**, and use this URL:
   ```text
   https://mcp.tldraw.com/mcp
   ```

### ChatGPT Web

Use the ChatGPT plugin.

To use the MCP server directly instead:
1. Go to **Plugins**, click **Add**, and select **Add a Custom MCP Server**.
2. Use this URL:
   ```text
   https://mcp.tldraw.com/mcp
   ```

### Cursor

Add this to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "tldraw": {
      "url": "https://mcp.tldraw.com/mcp"
    }
  }
}
```

Cursor opens a browser to sign in the first time it connects.

### VS Code

```bash
code --add-mcp '{"name":"tldraw","type":"http","url":"https://mcp.tldraw.com/mcp"}'
```

VS Code asks you to sign in the first time it starts the server.

### Antigravity

Add this to `~/.gemini/config/mcp_config.json`:

```json
{
  "mcpServers": {
    "tldraw": {
      "serverUrl": "https://mcp.tldraw.com/mcp"
    }
  }
}
```

Then open **Customizations**, go to **Installed**, and authenticate `tldraw`.

### Gemini CLI

```bash
gemini mcp add --transport http tldraw https://mcp.tldraw.com/mcp
```

Then run `/mcp auth tldraw` in Gemini CLI.

### Other MCP Clients

Add a remote MCP server named `tldraw` with this URL, then sign in:

```text
https://mcp.tldraw.com/mcp
```
