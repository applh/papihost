<?php
declare(strict_types=1);

namespace PapiHost\Actions;

use PapiHost\Core\ServiceContainer;

/**
 * Central prefix-routed registry of modular PapiHost domain action groups.
 *
 * Uses lazy per-domain instantiation so single REST or MCP tool requests only
 * autoload and construct the domain module whose prefix matches the request,
 * while tools/list and RBAC aggregation materialize all groups once per request.
 */
final class ActionRegistry
{
    /** @var array<string, class-string<ActionGroupInterface>> */
    private const REST_PREFIX_MAP = [
        'domains.' => DomainsActionGroup::class,
        'plugins.' => PluginsActionGroup::class,
        'hub.' => HubActionGroup::class,
        'db.mariadb.' => MariaDbActionGroup::class,
        'workspace.' => WorkspaceActionGroup::class,
    ];

    /** @var array<string, class-string<ActionGroupInterface>> */
    private const MCP_PREFIX_MAP = [
        'papihost_domains_' => DomainsActionGroup::class,
        'papihost_forms_' => DomainsActionGroup::class,
        'papihost_plugins_' => PluginsActionGroup::class,
        'papihost_hub_' => HubActionGroup::class,
        'papihost_kb_' => HubActionGroup::class,
        'papihost_features_' => HubActionGroup::class,
        'papihost_project_' => HubActionGroup::class,
        'papihost_handoff_' => HubActionGroup::class,
        'papihost_agent_inbox_' => HubActionGroup::class,
        'papihost_schema_' => HubActionGroup::class,
        'papihost_github_' => HubActionGroup::class,
        'papihost_ci_' => HubActionGroup::class,
        'papihost_mariadb_' => MariaDbActionGroup::class,
        'papihost_workspace_' => WorkspaceActionGroup::class,
    ];

    /** @var array<int, class-string<ActionGroupInterface>> */
    private const GROUP_CLASSES = [
        MariaDbActionGroup::class,
        WorkspaceActionGroup::class,
        DomainsActionGroup::class,
        PluginsActionGroup::class,
        HubActionGroup::class,
    ];

    /** @var array<class-string<ActionGroupInterface>, ActionGroupInterface> */
    private array $instances = [];

    /** @var string[]|null */
    private ?array $cachedWriteActions = null;

    /** @var string[]|null */
    private ?array $cachedRootAdminOnlyTools = null;

    /** @var string[]|null */
    private ?array $cachedMemberAllowedTools = null;

    /**
     * Dispatches a domain REST action via lazy prefix lookup.
     * Returns null when the action does not match any registered domain group.
     *
     * @param array<string, mixed> $body
     * @return array<string, mixed>|null
     */
    public function dispatchRest(string $action, array $body, ServiceContainer $services): ?array
    {
        foreach (self::REST_PREFIX_MAP as $prefix => $className) {
            if (str_starts_with($action, $prefix)) {
                return $this->group($className)->dispatchRest($action, $body, $services);
            }
        }
        return null;
    }

    /**
     * Maps a domain MCP tool invocation to its underlying REST action and payload.
     * Returns null when the tool does not match any registered domain group.
     *
     * @param array<string, mixed> $args
     * @return array{action: string, payload: array<string, mixed>}|null
     */
    public function mapMcpTool(string $toolName, array $args, string $actor): ?array
    {
        foreach (self::MCP_PREFIX_MAP as $prefix => $className) {
            if (str_starts_with($toolName, $prefix)) {
                return $this->group($className)->mapMcpTool($toolName, $args, $actor);
            }
        }
        return null;
    }

    /**
     * Returns all mutating REST actions declared by domain groups.
     *
     * @return string[]
     */
    public function writeActions(): array
    {
        if ($this->cachedWriteActions !== null) {
            return $this->cachedWriteActions;
        }
        $merged = [];
        foreach ($this->allGroups() as $group) {
            foreach ($group->writeActions() as $action) {
                $merged[] = $action;
            }
        }
        $this->cachedWriteActions = $merged;
        return $merged;
    }

    /**
     * Returns all root_admin-only MCP tool names declared by domain groups.
     *
     * @return string[]
     */
    public function rootAdminOnlyTools(): array
    {
        if ($this->cachedRootAdminOnlyTools !== null) {
            return $this->cachedRootAdminOnlyTools;
        }
        $merged = [];
        foreach ($this->allGroups() as $group) {
            foreach ($group->rootAdminOnlyTools() as $toolName) {
                $merged[] = $toolName;
            }
        }
        $this->cachedRootAdminOnlyTools = $merged;
        return $merged;
    }

    /**
     * Returns all member-allowed MCP tool names declared by domain groups.
     *
     * @return string[]
     */
    public function memberAllowedTools(): array
    {
        if ($this->cachedMemberAllowedTools !== null) {
            return $this->cachedMemberAllowedTools;
        }
        $merged = [];
        foreach ($this->allGroups() as $group) {
            foreach ($group->memberAllowedTools() as $toolName) {
                $merged[] = $toolName;
            }
        }
        $this->cachedMemberAllowedTools = $merged;
        return $merged;
    }

    /**
     * Returns all declarative MCP tool specs declared by domain groups.
     *
     * @return array<int, array{name: string, description: string, properties: array<string, array<string, mixed>>, required: string[]}>
     */
    public function mcpToolSpecs(): array
    {
        $specs = [];
        foreach ($this->allGroups() as $group) {
            foreach ($group->mcpToolSpecs() as $spec) {
                $specs[] = $spec;
            }
        }
        return $specs;
    }

    /**
     * Returns compact architecture metadata for status/introspection endpoints.
     *
     * @return array<int, array{domain: string, rest_prefixes: string[], mcp_prefixes: string[], tools_count: int}>
     */
    public function groupSummary(): array
    {
        $summary = [];
        foreach ($this->allGroups() as $group) {
            $summary[] = [
                'domain' => $group->domain(),
                'rest_prefixes' => $group->restActionPrefixes(),
                'mcp_prefixes' => $group->mcpToolPrefixes(),
                'tools_count' => count($group->mcpToolSpecs()),
            ];
        }
        return $summary;
    }

    /**
     * @return ActionGroupInterface[]
     */
    private function allGroups(): array
    {
        $groups = [];
        foreach (self::GROUP_CLASSES as $className) {
            $groups[] = $this->group($className);
        }
        return $groups;
    }

    /**
     * @param class-string<ActionGroupInterface> $className
     */
    private function group(string $className): ActionGroupInterface
    {
        if (!isset($this->instances[$className])) {
            $this->instances[$className] = new $className();
        }
        return $this->instances[$className];
    }
}
