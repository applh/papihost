import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const MANIFEST_PATH = path.join(ROOT, 'project-manifest.json');
const PHP_PROTOCOL_PATH = path.join(ROOT, 'php-src/src/McpProtocol.php');

interface ProjectManifest {
  schema_version: string;
  project_name: string;
  display_title: string;
  summary: string;
  runtime: {
    mcp_server_version: string;
    mcp_protocol_version: string;
    mcp_tools_count: number;
  };
  agent_hub: {
    compatible: boolean;
    role: string;
    min_hub_version: string;
    protocol_version: string;
    embedded_mcp_server: boolean;
  };
  entrypoints: Record<string, string | string[]>;
  docs_index: Array<{ path: string; doc_type: string; title: string; sha256: string }>;
  data_schemas: Record<string, string>;
  security_invariants: string[];
  verification_commands: string[];
  updated_at: string;
}

test('project-manifest.json is valid, references committed files, and aligns with McpProtocol::SERVER_VERSION', () => {
  const raw = fs.readFileSync(MANIFEST_PATH, 'utf8');
  const manifest = JSON.parse(raw) as ProjectManifest;

  assert.equal(manifest.schema_version, '1.0');
  assert.equal(manifest.project_name, 'papihost-core');
  assert.equal(manifest.agent_hub.compatible, true);
  assert.equal(manifest.agent_hub.embedded_mcp_server, true);

  const protocolPhp = fs.readFileSync(PHP_PROTOCOL_PATH, 'utf8');
  const versionMatch = protocolPhp.match(/public const SERVER_VERSION = '([^']+)';/);
  assert.ok(versionMatch, 'McpProtocol::SERVER_VERSION must be declared');
  assert.equal(manifest.runtime.mcp_server_version, versionMatch[1]);
  assert.equal(manifest.agent_hub.min_hub_version, versionMatch[1]);

  for (const [key, value] of Object.entries(manifest.entrypoints)) {
    const paths = Array.isArray(value) ? value : [value];
    for (const relPath of paths) {
      assert.ok(
        fs.existsSync(path.join(ROOT, relPath)),
        `entrypoints.${key} path must exist: ${relPath}`
      );
    }
  }

  assert.ok(manifest.docs_index.length >= 5, 'docs_index should catalog core project docs');
  for (const entry of manifest.docs_index) {
    assert.ok(entry.path && entry.doc_type && entry.title);
    const fullPath = path.join(ROOT, entry.path);
    assert.ok(fs.existsSync(fullPath), `docs_index path must exist: ${entry.path}`);
    assert.match(
      entry.sha256,
      /^[a-f0-9]{64}$/,
      `docs_index.sha256 must be a 64-hex SHA-256 digest: ${entry.path}`
    );
    const actualSha256 = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
    assert.equal(
      entry.sha256,
      actualSha256,
      `docs_index.sha256 must match live file contents: ${entry.path}`
    );
  }

  for (const [key, relPath] of Object.entries(manifest.data_schemas)) {
    assert.ok(
      fs.existsSync(path.join(ROOT, relPath)),
      `data_schemas.${key} path must exist: ${relPath}`
    );
  }

  // Hygiene guard: ensure zero bearer tokens, config blobs, preview hosts, or emails leak into manifest
  const forbiddenPatterns = [
    /ph_mcp_[a-f0-9]{16,}/i,
    /phcfg_[A-Za-z0-9_-]{16,}/,
    /\.run\.app/i,
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
  ];
  for (const pattern of forbiddenPatterns) {
    assert.equal(
      pattern.test(raw),
      false,
      `project-manifest.json must not match forbidden hygiene pattern: ${pattern}`
    );
  }
});
