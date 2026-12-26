import type { PluginManifest } from '../pluginManifest';
import { createPluginDefinition } from './types';

export const cacheWarmerEdgeManifest: PluginManifest = {
  schema_version: '1.0',
  slug: 'cache-warmer-edge',
  name: 'Cache Warmer & Prefix Purger',
  version: '1.0.0',
  description:
    'Batched public page cache warmer and granular path/prefix invalidator for 100p–1,000p+ domains, integrated with cron.tick and domain.published.',
  author: 'PapiHost Core',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['hooks', 'cache_purge_path', 'domain_zip_manifest', 'http_outbound', 'storage', 'mcp_tools'],
  hooks: ['domain.published', 'cron.tick'],
  routes: [],
  mcp_tools: [
    {
      name: 'plugin_cache_warmer_edge_warm',
      description: 'Queue and warm a bounded batch of routes for a domain to populate the static public cache.',
      read_only: false,
    },
    {
      name: 'plugin_cache_warmer_edge_purge_prefix',
      description: 'Purge a specific path or URI prefix from the public page cache without clearing the whole domain.',
      read_only: false,
    },
    {
      name: 'plugin_cache_warmer_edge_status',
      description: 'Inspect cache warmer queue depth, last warmed batch, and error counts.',
      read_only: true,
    },
  ],
  settings_schema: [
    {
      key: 'batch_size',
      label: 'Routes Warmed Per Tick',
      type: 'number',
      description: 'Maximum URLs fetched per cron.tick or MCP batch (1-50, shared-hosting safe).',
      default: 20,
    },
    {
      key: 'auto_queue_on_publish',
      label: 'Auto-Queue Routes on Domain Publish',
      type: 'boolean',
      description: 'Automatically enqueue domain routes when domain.published fires.',
      default: true,
    },
    {
      key: 'request_timeout_sec',
      label: 'Warm Request Timeout (seconds)',
      type: 'number',
      description: 'Per-URL HTTP timeout during cache warming (1-10s).',
      default: 5,
    },
  ],
  default_settings: {
    batch_size: 20,
    auto_queue_on_publish: true,
    request_timeout_sec: 5,
  },
};

const cacheWarmerEdgePhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $enqueueHost = static function (PluginContext $c, string $host, array $explicitRoutes = []): array {
        $cleanHost = strtolower(trim($host));
        if ($cleanHost === '') {
            return ['ok' => false, 'error' => 'Host is required.'];
        }
        $routes = $explicitRoutes !== [] ? $explicitRoutes : $c->listDomainRoutes($cleanHost);
        if ($routes === []) {
            $routes = ['/'];
        }
        $normalized = [];
        foreach ($routes as $r) {
            $p = '/' . ltrim(trim((string) $r), '/');
            if (!str_contains($p, '..')) {
                $normalized[$p] = true;
            }
        }
        $queue = $c->kvGet('queue', []);
        if (!is_array($queue)) {
            $queue = [];
        }
        foreach (array_keys($normalized) as $path) {
            $queue[] = ['host' => $cleanHost, 'path' => $path];
        }
        if (count($queue) > 5000) {
            $queue = array_slice($queue, -5000);
        }
        $c->kvSet('queue', $queue);
        return ['ok' => true, 'host' => $cleanHost, 'queued' => count($normalized), 'queue_total' => count($queue)];
    };

    $processBatch = static function (PluginContext $c, int $maxBatch = 0): array {
        $batchSize = $maxBatch > 0 ? min(50, $maxBatch) : max(1, min(50, (int) $c->getSetting('batch_size', 20)));
        $timeout = max(1, min(10, (int) $c->getSetting('request_timeout_sec', 5)));
        $queue = $c->kvGet('queue', []);
        if (!is_array($queue) || $queue === []) {
            return ['ok' => true, 'warmed' => 0, 'failed' => 0, 'remaining' => 0];
        }

        $batch = array_slice($queue, 0, $batchSize);
        $remaining = array_slice($queue, $batchSize);
        $warmed = 0;
        $failed = 0;
        $lastUrls = [];

        foreach ($batch as $item) {
            if (!is_array($item) || empty($item['host']) || empty($item['path'])) {
                continue;
            }
            $url = 'https://' . strtolower(trim((string) $item['host'])) . '/' . ltrim((string) $item['path'], '/');
            try {
                $res = $c->httpRequest('GET', $url, [
                    'timeout' => $timeout,
                    'max_bytes' => 4096,
                    'allow_self_host' => true,
                    'headers' => ['X-PapiHost-Warm' => '1'],
                ]);
                if ($res['status'] >= 200 && $res['status'] < 400) {
                    $warmed++;
                } else {
                    $failed++;
                }
                $lastUrls[] = ['url' => $url, 'status' => $res['status']];
            } catch (\\Throwable $e) {
                $failed++;
                $lastUrls[] = ['url' => $url, 'error' => substr($e->getMessage(), 0, 120)];
            }
        }

        $c->kvSet('queue', array_values($remaining));
        $stats = [
            'last_run_at' => gmdate('c'),
            'last_warmed' => $warmed,
            'last_failed' => $failed,
            'remaining' => count($remaining),
            'recent' => array_slice($lastUrls, 0, 15),
        ];
        $c->kvSet('stats', $stats);

        return ['ok' => true, 'warmed' => $warmed, 'failed' => $failed, 'remaining' => count($remaining)];
    };

    $ctx->on('domain.published', static function (array $payload, PluginContext $c) use ($enqueueHost): void {
        if (!(bool) $c->getSetting('auto_queue_on_publish', true)) {
            return;
        }
        $host = strtolower(trim((string) ($payload['host'] ?? $payload['primary_host'] ?? '')));
        if ($host !== '') {
            $enqueueHost($c, $host);
        }
    });

    $ctx->on('cron.tick', static function (array $tick, PluginContext $c) use ($processBatch): array {
        return $processBatch($c);
    });

    $ctx->registerMcpTool(
        'plugin_cache_warmer_edge_warm',
        'Enqueue domain routes and immediately warm up to batch_size URLs.',
        [
            'type' => 'object',
            'properties' => [
                'host' => ['type' => 'string', 'description' => 'Managed domain hostname'],
                'routes' => ['type' => 'array', 'description' => 'Optional explicit list of paths to warm'],
                'run_now' => ['type' => 'boolean', 'description' => 'Process first batch immediately (default true)'],
            ],
            'required' => ['host'],
        ],
        static function (array $args, PluginContext $c) use ($enqueueHost, $processBatch): array {
            $explicit = is_array($args['routes'] ?? null) ? $args['routes'] : [];
            $queued = $enqueueHost($c, (string) ($args['host'] ?? ''), $explicit);
            if (!($queued['ok'] ?? false)) {
                return $queued;
            }
            $runNow = array_key_exists('run_now', $args) ? (bool) $args['run_now'] : true;
            $batch = $runNow ? $processBatch($c) : ['warmed' => 0, 'failed' => 0, 'remaining' => $queued['queue_total']];
            return ['ok' => true, 'queued' => $queued, 'batch' => $batch];
        },
        false
    );

    $ctx->registerMcpTool(
        'plugin_cache_warmer_edge_purge_prefix',
        'Granularly purge a single URI path or URI prefix from the public page cache.',
        [
            'type' => 'object',
            'properties' => [
                'host' => ['type' => 'string', 'description' => 'Managed domain hostname'],
                'prefix' => ['type' => 'string', 'description' => 'Path or prefix to purge (e.g. "/blog/")'],
                'exact_path' => ['type' => 'boolean', 'description' => 'If true, purge only the exact path'],
            ],
            'required' => ['host', 'prefix'],
        ],
        static function (array $args, PluginContext $c): array {
            $host = strtolower(trim((string) ($args['host'] ?? '')));
            $prefix = trim((string) ($args['prefix'] ?? ''));
            if (!empty($args['exact_path'])) {
                $deleted = $c->purgePublicCachePath($host, $prefix);
                return ['ok' => true, 'host' => $host, 'path' => $prefix, 'deleted' => $deleted ? 1 : 0];
            }
            $count = $c->purgePublicCachePrefix($host, $prefix);
            return ['ok' => true, 'host' => $host, 'prefix' => $prefix, 'deleted' => $count];
        },
        false
    );

    $ctx->registerMcpTool(
        'plugin_cache_warmer_edge_status',
        'Inspect current cache warmer queue depth and latest batch warming statistics.',
        ['type' => 'object', 'properties' => new \\stdClass()],
        static function (array $args, PluginContext $c): array {
            $queue = $c->kvGet('queue', []);
            $stats = $c->kvGet('stats', []);
            return [
                'ok' => true,
                'queue_depth' => is_array($queue) ? count($queue) : 0,
                'stats' => is_array($stats) ? $stats : [],
            ];
        },
        true
    );
};
`;

export const cacheWarmerEdgePlugin = createPluginDefinition(
  'cache-warmer-edge',
  'performance',
  'Batched public page cache warmer and granular path/prefix invalidator for 100p–1,000p+ domains via cron.tick and MCP.',
  ['Shared-hosting safe batched warming', 'Granular path & prefix cache purge', 'Auto-queues routes on domain.published'],
  'Install and enable, call plugin_cache_warmer_edge_purge_prefix or plugin_cache_warmer_edge_warm, and check plugin_cache_warmer_edge_status.',
  cacheWarmerEdgeManifest,
  cacheWarmerEdgePhp,
  `# Cache Warmer & Prefix Purger\n\nKeeps 100p–1,000p+ static and CMS domains fast on shared hosting by warming pages in bounded \`cron.tick\` batches and invalidating only changed URI prefixes via \`cache_purge_path\`.\n\n## MCP Tools\n- \`plugin_cache_warmer_edge_warm\` (write)\n- \`plugin_cache_warmer_edge_purge_prefix\` (write)\n- \`plugin_cache_warmer_edge_status\` (read-only)\n`
);
