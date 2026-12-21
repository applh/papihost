<?php
declare(strict_types=1);

/**
 * PapiHost Direct PHP MCP Server Front Controller (Document Root)
 *
 * Exposes a standard MCP Streamable HTTP endpoint (protocol 2025-03-26 / 2025-06-18)
 * directly from PHP shared hosting at /mcp (via .htaccess) or /mcp.php (without mod_rewrite).
 * Authenticate standard MCP clients using Authorization: Bearer <MCP_TOKEN>.
 */

require_once dirname(__DIR__) . '/bootstrap.php';

(new PapiHost\McpServer())->handleHttpRequest();
