<?php
declare(strict_types=1);

namespace PapiHost\Actions;

use PapiHost\McpProtocol;

/**
 * Static-only helper for building declarative MCP tool specifications and
 * compiling them into MCP Streamable HTTP tool definitions with JSON Schema,
 * inferred output schemas, and mutating/read-only annotations.
 */
final class ToolSpec
{
    private function __construct()
    {
    }

    /**
     * Declares a compact MCP tool specification for an ActionGroupInterface implementation.
     *
     * @param array<string, array<string, mixed>> $properties
     * @param string[] $required
     * @return array{name: string, description: string, properties: array<string, array<string, mixed>>, required: string[], additionalProperties: bool}
     */
    public static function def(
        string $name,
        string $description,
        array $properties = [],
        array $required = [],
        bool $additionalProperties = false
    ): array {
        return [
            'name' => $name,
            'description' => $description,
            'properties' => $properties,
            'required' => $required,
            'additionalProperties' => $additionalProperties,
        ];
    }

    /**
     * Compiles a declarative ToolSpec array into the full MCP tools/list object.
     *
     * @param array{name: string, description: string, properties: array<string, array<string, mixed>>, required: string[], additionalProperties?: bool} $spec
     * @return array<string, mixed>
     */
    public static function toMcpTool(array $spec, bool $isMutating): array
    {
        $name = (string) $spec['name'];
        $properties = $spec['properties'];
        $required = $spec['required'];
        $additionalProperties = (bool) ($spec['additionalProperties'] ?? false);

        $schema = [
            'type' => 'object',
            'properties' => count($properties) === 0 ? new \stdClass() : $properties,
            'additionalProperties' => $additionalProperties,
        ];
        if (count($required) > 0) {
            $schema['required'] = $required;
        }

        return [
            'name' => $name,
            'description' => (string) $spec['description'],
            'inputSchema' => $schema,
            'outputSchema' => McpProtocol::inferOutputSchema($name),
            'annotations' => McpProtocol::inferToolAnnotations($name, $isMutating),
        ];
    }
}
