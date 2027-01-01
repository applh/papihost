<?php
declare(strict_types=1);

namespace PapiHost\Actions;

use PapiHost\Core\ServiceContainer;

/**
 * Contract for a modular domain action and MCP tool group.
 *
 * Each concrete group co-locates its REST dispatch arms, MCP tool-to-action
 * mappings, JSON Schema tool specs, write-action guards, and RBAC tier lists
 * in a single PSR-4 autoloaded class under PapiHost\Actions.
 */
interface ActionGroupInterface
{
    /**
     * Canonical short domain identifier (e.g. "domains", "plugins", "hub", "mariadb", "workspace").
     */
    public function domain(): string;

    /**
     * REST action prefixes owned exclusively by this group (e.g. ["domains."]).
     *
     * @return string[]
     */
    public function restActionPrefixes(): array;

    /**
     * MCP tool name prefixes owned exclusively by this group (e.g. ["papihost_domains_", "papihost_forms_"]).
     *
     * @return string[]
     */
    public function mcpToolPrefixes(): array;

    /**
     * Mutating REST action identifiers blocked in read-only mode (unless dry_run is true).
     *
     * @return string[]
     */
    public function writeActions(): array;

    /**
     * MCP tool names restricted strictly to the root_admin tier.
     *
     * @return string[]
     */
    public function rootAdminOnlyTools(): array;

    /**
     * MCP tool names explicitly allowed for member-scoped tokens.
     *
     * @return string[]
     */
    public function memberAllowedTools(): array;

    /**
     * Dispatches a REST action belonging to this group.
     * Returns null when the action is not recognized by this group.
     *
     * @param array<string, mixed> $body
     * @return array<string, mixed>|null
     */
    public function dispatchRest(string $action, array $body, ServiceContainer $services): ?array;

    /**
     * Maps an MCP tool invocation to a REST action + normalized payload.
     * Returns null when the tool is not recognized by this group.
     *
     * @param array<string, mixed> $args
     * @return array{action: string, payload: array<string, mixed>}|null
     */
    public function mapMcpTool(string $toolName, array $args, string $actor): ?array;

    /**
     * Returns raw MCP tool specifications built via ToolSpec::def().
     *
     * @return array<int, array{name: string, description: string, properties: array<string, array<string, mixed>>, required: string[]}>
     */
    public function mcpToolSpecs(): array;
}
