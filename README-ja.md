<!-- markdownlint-disable MD013 -->
# MCP Server for Notion

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](https://www.gnu.org/licenses/agpl-3.0) [![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.0.0-success.svg)](https://nodejs.org/) [![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue.svg)](https://www.typescriptlang.org/) [![MCP SDK](https://img.shields.io/badge/MCP_SDK-v2-blue.svg)](https://ts.sdk.modelcontextprotocol.io/v2/) [![Docker](https://img.shields.io/badge/Docker-29.1.0-blue.svg?logo=docker\&logoColor=white)](https://www.docker.com/)

このツールは、Notion API を MCP (Model Context Protocol) サーバーとして提供するものである。
AI エージェントが Notion ページ操作およびデータベース操作を行うことを可能にする。

## 特徴

### ページおよびデータベース操作

検索、取得、作成、更新、ブロック追加などの主要な操作をサポートする。

### ファイルベースの操作

ページコンテンツ (JSON) をファイルに保存/読み込みすることで、LLM のトークン使用量を大幅に削減する。

### 必要な情報の抽出 (extract)

API のレスポンスから必要なプロパティのみを抽出することで、コンテキストサイズを最適化する。

### Streamable HTTP の常駐サーバー

MCP TypeScript SDK v2 (プロトコル 2026-07-28) で実装し、Streamable HTTP のステートレスなサーバーとして常駐する。
2025 年版プロトコルのクライアントにも同じエンドポイントで応答する。

## 構成

```mermaid
flowchart LR
  C[MCP クライアント] -- "http://127.0.0.1:8080/mcp" --> I["ingress<br>nginx"]
  I -- "playground-net<br>internal" --> M["notion-mcp<br>Node.js"]
  M -- playground-net --> S[squid-proxy]
  S -- proxy-net --> A[Notion API]
```

| コンテナ | 役割 |
|---|---|
| ingress | `127.0.0.1` にのみポートを公開する入口である |
| notion-mcp | MCP サーバー本体である。internal ネットワークにのみ所属する |
| squid-proxy | Notion のドメインへの通信のみを許可するプロキシである |

| エンドポイント | 内容 |
|---|---|
| `/mcp` | Streamable HTTP の MCP エンドポイントである |
| `/healthz` | 死活監視用であり、`{"status":"ok"}` を返す |

## クイックスタート

### Docker (推奨)

1. インストール:

    ```bash
    git clone https://github.com/acckkiie/notion-mcp
    cd notion-mcp
    ```

2. 設定:
    `.env.example` をコピーして `.env` を作成し、値を設定する。

    ```bash
    cp .env.example .env
    ```

    | 変数 | 必須 | 内容 |
    |---|---|---|
    | `NOTION_API_KEY` | ○ | Notion インテグレーションのトークン |
    | `HOST_WORKSPACE_PATH` | ○ | コンテナの `/workspace` として共有するホスト側の絶対パス |
    | `NOTION_MCP_PORT` | - | ingress のホスト側ポート (既定: `8080`) |

3. 起動:

    ```bash
    docker compose up -d --build
    docker compose ps   # 3 コンテナが healthy になることを確認する
    curl http://127.0.0.1:8080/healthz
    ```

    `restart: unless-stopped` を指定しているため、以降は Docker の起動時に自動で起動する。
    なお、`docker compose stop` などで手動停止した場合は `docker compose up -d` で戻す。

### ローカル開発環境

```bash
npm install
npm run dev   # .env を読み込み、http://127.0.0.1:8000/mcp で待ち受ける
```

| 変数 | 既定値 | 内容 |
|---|---|---|
| `MCP_HOST` | `127.0.0.1` | 待ち受けアドレス (コンテナ内は `0.0.0.0`) |
| `MCP_PORT` | `8000` | 待ち受けポート |
| `MCP_ALLOWED_HOSTS` | `localhost,127.0.0.1,[::1]` | 許可する `Host` / `Origin` のホスト名 (カンマ区切り) |

## MCP クライアント設定

クライアントはサーバーを起動しない。起動済みのサーバーの URL へ接続するだけである。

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

## セキュリティ

- ingress は `127.0.0.1` にのみ公開する。
- サーバーは DNS rebinding 対策として `Host` / `Origin` ヘッダーを検証し、許可外の値には `403` を返す。
- Notion API 以外への外向き通信は squid-proxy で拒否する。
- 認証は備えていないため、同じマシン上の他のプロセスからは呼び出せる点に注意が必要である。

## ライセンス

[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)
