<!-- markdownlint-disable MD013 -->
# MCP Server for Notion

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](https://www.gnu.org/licenses/agpl-3.0) [![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.0.0-success.svg)](https://nodejs.org/) [![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue.svg)](https://www.typescriptlang.org/) [![MCP SDK](https://img.shields.io/badge/MCP_SDK-v2-blue.svg)](https://ts.sdk.modelcontextprotocol.io/v2/) [![Docker](https://img.shields.io/badge/Docker-29.1.0-blue.svg?logo=docker\&logoColor=white)](https://www.docker.com/)

This tool provides the Notion API as an MCP (Model Context Protocol) server.
It enables AI agents to search, view, create, and update
Notion pages, as well as operate on databases.

## Features

### Page & Database Operations

Supports major operations such as search, retrieval, creation, updates, and appending blocks.

### File-based Operations

Drastically reduces LLM token usage by saving/loading page content (JSON) to/from files.

### Response Extraction (extract)

Optimizes context size by extracting only the necessary properties from the API response.

### Resident Streamable HTTP Server

Built on MCP TypeScript SDK v2 (protocol 2026-07-28) and runs as a stateless Streamable HTTP server.
The same endpoint also serves clients that speak the 2025 protocol revisions.

## Architecture

```mermaid
flowchart LR
  C[MCP client] -- "http://127.0.0.1:8080/mcp" --> I["ingress<br>nginx"]
  I -- "playground-net<br>internal" --> M["notion-mcp<br>Node.js"]
  M -- playground-net --> S[squid-proxy]
  S -- proxy-net --> A[Notion API]
```

| Container | Role |
|---|---|
| ingress | Entry point published on `127.0.0.1` only |
| notion-mcp | The MCP server, attached to the internal network only |
| squid-proxy | Proxy that allows only Notion domains |

| Endpoint | Description |
|---|---|
| `/mcp` | Streamable HTTP MCP endpoint |
| `/healthz` | Liveness probe returning `{"status":"ok"}` |

## Quick Start

### Docker (Recommended)

1. Install:

    ```bash
    git clone https://github.com/acckkiie/notion-mcp
    cd notion-mcp
    ```

2. Configure:
    Copy `.env.example` to `.env` and fill in the values.

    ```bash
    cp .env.example .env
    ```

    | Variable | Required | Description |
    |---|---|---|
    | `NOTION_API_KEY` | yes | Notion integration token |
    | `HOST_WORKSPACE_PATH` | yes | Absolute host path shared as `/workspace` in the container |
    | `NOTION_MCP_PORT` | no | Host port of the ingress (default: `8080`) |

3. Start:

    ```bash
    docker compose up -d --build
    docker compose ps   # all 3 containers should become healthy
    curl http://127.0.0.1:8080/healthz
    ```

    With `restart: unless-stopped`, the stack starts automatically together with Docker.
    If you stop it manually (e.g. `docker compose stop`), bring it back with `docker compose up -d`.

### Local Development Environment

```bash
npm install
npm run dev   # loads .env and listens on http://127.0.0.1:8000/mcp
```

| Variable | Default | Description |
|---|---|---|
| `MCP_HOST` | `127.0.0.1` | Listen address (`0.0.0.0` inside the container) |
| `MCP_PORT` | `8000` | Listen port |
| `MCP_ALLOWED_HOSTS` | `localhost,127.0.0.1,[::1]` | Allowed `Host` / `Origin` hostnames (comma separated) |

## MCP Client Configuration

Clients do not launch the server; they only connect to the URL of the running server.

### Antigravity

`~/.gemini/antigravity/mcp_config.json`:

```json
{
  "mcpServers": {
    "notion-mcp": {
      "url": "http://127.0.0.1:8080/mcp"
    }
  }
}
```

### Claude Code

`~/.claude.json`:

```json
{
  "mcpServers": {
    "notion-mcp": {
      "type": "http",
      "url": "http://127.0.0.1:8080/mcp"
    }
  }
}
```

## Security

- The ingress is published on `127.0.0.1` only.
- The server validates the `Host` / `Origin` headers against DNS rebinding and answers `403` otherwise.
- Outbound traffic other than the Notion API is denied by squid-proxy.
- There is no authentication, so other processes on the same machine can call the server.

## License

[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)
