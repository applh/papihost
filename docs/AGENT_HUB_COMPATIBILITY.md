# Agent Hub Compatibility Guide (`papihost-core`)

This repository implements **PapiHost** — the central shared-hosting PHP 8.1+ MCP server (`php-src`) and Next.js Control Plane — and adopts the Agent Hub `project-manifest.json` convention (`project-manifest-json-agent-hub-repo-convention`, schema `1.0`).

## Stack Role

- **Role**: `hub_server` (`embedded_mcp_server: true`)
- **Control Plane MCP Endpoint**: `/api/mcp` (`app/api/mcp/route.ts`)
- **Direct PHP MCP Endpoint**: `/mcp` (`php-src/src/McpServer.php`, currently `1.8.1`, protocol `2025-03-26`, `86` member tools / `126` admin tools / `181` total `root_admin` tools)
- **Redacted CI Status Ingest Endpoints**: `POST /ci/ingest` & `POST /api/ci/ingest` (PHP) / `POST /api/hub/ci-ingest` (Next.js), authenticated strictly via non-MCP `ci_ingest` bearer token
- **Storage**: SQLite (`DELETE` journal mode + `busy_timeout=5000`) by default with optional encrypted MariaDB binding for Agent Hub.

## Manifest Alignment Rules

Whenever a release changes any of the following, update `/project-manifest.json` in the same change set:

1. `runtime.mcp_server_version` and `agent_hub.min_hub_version` must match `McpProtocol::SERVER_VERSION` in `php-src/src/McpProtocol.php`.
2. `runtime.mcp_tools_count` must match the exposed MCP tool count for admin tokens.
3. Every file path in `entrypoints`, `docs_index`, and `data_schemas` must point strictly to an existing committed file in this repository.
4. `updated_at` should reflect the UTC timestamp of the last manifest update.

## Pre-Push Hygiene Checklist

- Validate `/project-manifest.json` with `npx --yes tsx --test lib/projectManifest.test.ts`.
- Confirm **zero** API keys, `ph_mcp_`/`phcfg_` bearer tokens, private hostnames, ephemeral preview URLs, or personal email addresses appear in `/project-manifest.json` or documentation files.
- Keep `docs/agent-hub/README.md` and `php-src/README.md` in sync with new MCP tool groups and schema versions.
