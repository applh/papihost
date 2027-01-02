<?php
declare(strict_types=1);

/**
 * PapiHost PHP Shared Hosting Agent Configuration (Confidential — Outside Document Root)
 *
 * Copy this file to config/config.php on your target shared hosting server and set
 * strong random credentials generated from the PapiHost console.
 * Keep this directory outside your web server's public/ document root and never
 * commit config/config.php to version control.
 */

$baseDir = dirname(__DIR__);

return [
    // Public identifier sent in X-PapiHost-Key
    'api_key' => 'REPLACE_WITH_GENERATED_API_KEY',

    // 64-character hex secret used for HMAC-SHA256 request signatures
    'hmac_secret' => 'REPLACE_WITH_GENERATED_HMAC_SECRET',

    // Root directory the agent is allowed to manage (confined via realpath)
    // Examples:
    //   $baseDir . '/site'                -> isolated managed site folder
    //   dirname($baseDir) . '/public_html' -> sibling public_html directory
    //   dirname($baseDir)                  -> parent hosting directory
    'site_root' => $baseDir . '/site',

    // Confidential runtime directory for nonces, rate-limit counters, audit logs, and SQLite DB
    'data_dir' => $baseDir . '/storage/data',

    // Confidential directory for automatic pre-write and pre-deploy backup snapshots
    'backup_dir' => $baseDir . '/storage/backups',

    // Confidential directory for isolated per-member SQLite databases & ZIP virtual filesystems
    'workspaces_dir' => $baseDir . '/storage/workspaces',

    // Set true to block all file writes, deletes, deployments, and rollbacks
    'read_only' => false,

    // Set true only if AI agents are allowed to execute INSERT/UPDATE/DELETE/DDL via PDO
    'allow_db_writes' => false,

    // Optional IP allowlist (e.g. ['203.0.113.10']). Empty array allows any IP with valid HMAC.
    'allowed_ips' => [],

    // Maximum single file write/upload size in bytes (default: 5 MB)
    'max_file_bytes' => 5 * 1024 * 1024,

    // Maximum signed requests allowed per minute per API key
    'rate_limit_per_min' => 120,

    // Replay protection clock skew tolerance in seconds
    'timestamp_tolerance_sec' => 300,

    // Optional PDO database connection (SQLite or MySQL/MariaDB)
    'db' => [
        // Example SQLite: 'sqlite:' . $baseDir . '/storage/data/app.sqlite'
        // Example MySQL:  'mysql:host=localhost;dbname=my_db;charset=utf8mb4'
        'dsn' => 'sqlite:' . $baseDir . '/storage/data/app.sqlite',
        'username' => '',
        'password' => '',
    ],

    // Multi-database MariaDB registry & Site/Workspace access governance (outside public/)
    // Passwords saved via the Admin UI are AES-256-GCM encrypted in storage/data/mariadb.sqlite.
    // Static env-backed profiles & grants can also be declared here:
    'mariadb' => [
        'enabled' => true,
        'sqlite_path' => $baseDir . '/storage/data/mariadb.sqlite',
        'default_connect_timeout_sec' => 5,
        'databases' => [
            // 'shop_prod' => [
            //     'label' => 'Production Storefront',
            //     'host' => 'db5000000000.hosting-data.io',
            //     'port' => 3306,
            //     'socket' => '',
            //     'database' => 'dbs12345678',
            //     'username' => 'dbu1234567',
            //     'password' => getenv('MARIADB_PASS_SHOP_PROD') ?: '',
            //     'charset' => 'utf8mb4',
            //     'tls_mode' => 'preferred',
            //     'allow_writes' => true,
            // ],
        ],
        'grants' => [
            // [
            //     'database_alias' => 'shop_prod',
            //     'target_type' => 'site', // 'site' or 'workspace'
            //     'target_id' => 'shop.applh.com',
            //     'permission' => 'read_write', // 'read_only' or 'read_write'
            //     'allow_ddl' => false,
            //     'table_prefix' => 'shop_',
            //     'max_rows' => 1000, // Per-query API/MCP JSON cap (1-50000); does not limit table rows or PDO plugins
            //     'enabled' => true,
            // ],
        ],
    ],

    // Optional explicit PHP error log path (defaults to php.ini error_log if empty)
    'error_log_path' => '',

    // Allowlisted scheduled PHP scripts invokable via bin/cron.php (CLI), /api/cron.run, or /mcp
    // Example: 'cache_cleanup' => $baseDir . '/jobs/cleanup.php'
    'cron_jobs' => [
        'cache_gc' => $baseDir . '/bin/jobs/cache_gc.php',
        'cache_stats' => $baseDir . '/bin/jobs/cache_stats.php',
        'plugin_cron' => $baseDir . '/bin/plugin_cron.php',
    ],

    // Hardened public wake-up endpoint (GET /_heartbeat) for shared PHP hosts without native crontab.
    // Protected by a file-mtime cooldown stamp + non-blocking flock(); always returns constant 200 {"ok":true}
    // while recording private timestamps & success-rate stats inspectable via `papihost_heartbeat_stats`.
    'heartbeat' => [
        'enabled' => true,
        'cooldown_sec' => 60,     // Minimum seconds between task executions (10..86400)
        'schedules_limit' => 10,  // Max due workspace webhooks processed per heartbeat tick (1..50)
        'run_schedules' => true,
        'run_plugin_cron' => true,
        'run_cache_gc' => true,
        'run_notfound_compact' => true, // Drain & compact notfound_spool.ndjson during heartbeat
        'max_history' => 200,     // Rolling window of recent executed runs retained in heartbeat_stats.json
    ],

    // Shared-hosting-safe 404 monitor (SEO broken-link tracking + attack probe detection).
    // Live 404s append in <1 ms to a size-capped NDJSON spool (no raw IPs, query strings stripped);
    // `/_heartbeat` (or `notfound.compact`) drains and aggregates into bounded `notfound_stats.json`.
    'notfound_monitor' => [
        'enabled' => true,
        'spool_max_bytes' => 1048576, // 1 MB hard spool cap (64 KB .. 10 MB)
        'max_paths' => 500,           // Bounded unique paths retained in notfound_stats.json (50..5000)
        'retention_days' => 30,       // Prune stale 404 paths older than N days (1..365)
        'burst_threshold' => 10,      // Flag daily-salted IP hash with >= N probe hits in 24h
    ],

    // Contact form routing for applh.com (reads server env vars or defaults to contact@applh.com)
    'contact' => [
        'from' => getenv('CONTACT_FROM_EMAIL') ?: (getenv('MAIL_FROM') ?: 'contact@applh.com'),
        'to' => getenv('CONTACT_TO_EMAIL') ?: (getenv('MAIL_TO') ?: 'contact@applh.com'),
    ],

    // Outbound MCP email delivery (uses PHP mail() by default, or SMTP when smtp.host is set)
    'mail' => [
        'enabled' => true,
        'from' => getenv('MAIL_FROM') ?: 'contact@applh.com',
        'from_name' => 'PapiHost',
        'rate_limit_per_hour' => 30,
        // Optional recipient domain allowlist (e.g. ['applh.com', 'example.org']). Empty allows any valid recipient.
        'allowed_domains' => [],
        'smtp' => [
            'host' => getenv('SMTP_HOST') ?: '',
            'port' => (int) (getenv('SMTP_PORT') ?: 587),
            'encryption' => getenv('SMTP_ENCRYPTION') ?: 'starttls', // 'starttls', 'tls', or 'none'
            'username' => getenv('SMTP_USER') ?: '',
            'password' => getenv('SMTP_PASS') ?: '',
            'timeout' => 15,
        ],
    ],

    // Per-member virtual workspaces (multiple SQLite DBs + ZIP archive virtual filesystem)
    'workspaces' => [
        'default_quota_bytes' => 25 * 1024 * 1024, // 25 MB per member
        'max_quota_bytes' => 250 * 1024 * 1024,    // 250 MB ceiling
        'max_dbs_per_member' => 10,
        'max_vfs_entries' => 500,
        'max_single_file_bytes' => 25 * 1024 * 1024,
        'max_import_zip_bytes' => 50 * 1024 * 1024,
        'allow_db_writes' => true,
    ],

    // Full-project ZIP release upgrade limits and remote URL host allowlist
    'deploy' => [
        'max_zip_bytes' => 50 * 1024 * 1024,
        'max_uncompressed_bytes' => 150 * 1024 * 1024,
        'max_single_file_bytes' => 20 * 1024 * 1024,
        'max_zip_files' => 3000,
        'allowed_zip_hosts' => [
            'github.com',
            'codeload.github.com',
            'objects.githubusercontent.com',
            'release-assets.githubusercontent.com',
            'gitlab.com',
        ],
    ],

    // Direct PHP MCP Streamable HTTP endpoint (/mcp)
    // Allows any standard MCP client to connect directly with Authorization: Bearer <token>.
    'mcp' => [
        'enabled' => true,
        // Primary admin Bearer token (or set PAPIHOST_MCP_TOKEN in server environment)
        'token' => getenv('PAPIHOST_MCP_TOKEN') ?: 'REPLACE_WITH_GENERATED_MCP_TOKEN',
        // Optional additional scoped tokens:
        // [
        //   ['label' => 'Member Agent', 'token' => 'ph_mcp_...', 'scope' => 'member', 'member_id' => 'ada-dev', 'allow_email' => false],
        // ]
        'tokens' => [],
        // Optional explicit browser origins allowed for CORS (never use '*'). Leave empty for CLI/server MCP clients.
        'allowed_origins' => [],
    ],

    // SEO bot referencing switch (default false when SEO_INDEXING_ENABLED is unset or 0)
    'seo' => [
        'allow_bots' => false,
    ],

    // Two-tier IONOS shared-hosting cache subsystem (public Apache bypass + private SQLite/disk hybrid store)
    'cache' => [
        'enabled' => true,
        'storage_dir' => $baseDir . '/storage/cache',
        'public_cache_dir' => $baseDir . '/public/cache/public',
        'domains_cache_file' => $baseDir . '/config/domains.cache.php',
        'public_bypass_enabled' => true,
        'sqlite_journal_mode' => 'DELETE',             // 'DELETE' (IONOS NFS-safe default) or 'WAL'
        'blob_threshold_bytes' => 65536,               // <= 64 KB stored in SQLite BLOB, > 64 KB on disk
        'max_disk_bytes' => 500 * 1024 * 1024,         // 500 MB soft cap for storage/cache/private
        'max_disk_files' => 10000,                     // Hard inode guard for storage/cache/private
        'max_single_entry_bytes' => 150 * 1024 * 1024, // 150 MB Zip Bomb ceiling
        'touch_throttle_sec' => 300,                   // Update LRU timestamp at most every 5 min
        'probabilistic_gc_percent' => 1,               // 1% fallback GC chance on write when cron is inactive
        'public_default_ttl_sec' => 3600,              // Default Cache-Control max-age for public cached assets
        'private_cache_control' => 'private, no-cache, must-revalidate',
    ],

    // Management-plane host isolation: when non-empty, /api/*, /mcp, and /workspace/*
    // only execute on these hostnames (leaving hosted customer/proxied domains isolated).
    // Example: ['admin.applh.com', 'applh.com']
    'management_hosts' => [],

    // Dynamic Root Admin multi-domain manager (SQLite registry + private Single-HTML & ZIP-Site storage)
    'domains_manager' => [
        'storage_dir' => $baseDir . '/storage/domains',
        'sqlite_path' => $baseDir . '/storage/data/domains.sqlite',
        'max_html_bytes' => 2 * 1024 * 1024,               // 2 MB cap for Single-HTML domains
        'max_zip_bytes' => 50 * 1024 * 1024,               // 50 MB compressed ZIP upload/download cap
        'max_zip_uncompressed_bytes' => 150 * 1024 * 1024, // 150 MB total uncompressed ceiling
        'max_zip_single_file_bytes' => 20 * 1024 * 1024,   // 20 MB single asset ceiling
        'max_zip_files' => 5000,                           // Max entries per ZIP site archive
        'staged_zip_ttl_sec' => 3600,                      // Auto-prune incomplete _staging/ uploads after 1 hour
        // Optional remote ZIP host allowlist (empty = any public HTTPS host guarded by ProxySecurityGuard;
        // set e.g. ['github.com', 'codeload.github.com', 'objects.githubusercontent.com'] for strict lockdown)
        'allowed_zip_hosts' => [],
    ],

    // Domain Forms Engine (JSON-defined forms for zip_site, proxy, and single_html domains)
    // Form JSON files reference only alias keys here — never raw email addresses, webhook URLs, or secrets.
    'forms' => [
        'enabled' => true,
        'builder_enabled' => true,
        'builder_path' => '/forms-builder',
        'email_aliases' => [
            'default' => getenv('CONTACT_TO_EMAIL') ?: (getenv('MAIL_TO') ?: 'contact@applh.com'),
            'support' => getenv('CONTACT_TO_EMAIL') ?: (getenv('MAIL_TO') ?: 'contact@applh.com'),
            'sales' => getenv('CONTACT_TO_EMAIL') ?: (getenv('MAIL_TO') ?: 'contact@applh.com'),
        ],
        'webhook_aliases' => [
            // 'crm_leads' => [
            //     'url' => 'https://hooks.example.com/leads',
            //     'secret' => getenv('FORMS_WEBHOOK_SECRET') ?: '',
            //     'headers' => ['Authorization' => 'Bearer REPLACE_WITH_ENV_SECRET'],
            // ],
        ],
    ],

    // ZIP-based PHP Plugin System (extracted outside public/ in storage/plugins/)
    'plugins' => [
        'enabled' => true,
        'safe_mode' => false, // Emergency kill-switch (or set env PAPIHOST_PLUGINS_SAFE_MODE=1)
        'storage_dir' => $baseDir . '/storage/plugins',
        'sqlite_path' => $baseDir . '/storage/data/plugins.sqlite',
        'max_zip_mb' => 15,
        'max_uncompressed_mb' => 50,
        'max_files' => 1500,
        'allow_url_install' => true,
        // Optional remote host allowlist for URL/Git plugin installs (empty = any public HTTPS host via ProxySecurityGuard)
        'allowed_zip_hosts' => [
            'github.com',
            'api.github.com',
            'codeload.github.com',
            'objects.githubusercontent.com',
            'release-assets.githubusercontent.com',
            'gitlab.com',
            'bitbucket.org',
            'codeberg.org',
        ],
        'block_high_risk_php' => true, // Block critical PHP primitives (eval, exec, shell_exec, proc_open, backticks)
        'max_runtime_errors' => 5,     // Circuit breaker: auto-disable plugin after N runtime exceptions
        // Dual-mode Ed25519 detached signature verification (ext-sodium)
        // Generate keys & sign ZIPs with: php bin/plugin_sign.php keygen | sign
        'signing' => [
            'require_signature' => false, // Set true in production to reject unsigned plugin ZIPs
            'trusted_public_keys' => [
                // 'release-key-1' => getenv('PAPIHOST_PLUGIN_SIGNING_PUBKEY') ?: '',
            ],
        ],
        // Named server-side credential profiles for private Git repositories (never exposed to browser or MCP)
        'git_credentials' => [
            // 'github_internal' => [
            //     'provider' => 'github', // github | gitlab | bitbucket | codeberg | bearer | basic
            //     'token' => getenv('PAPIHOST_GIT_GITHUB_TOKEN') ?: '',
            //     'username' => '', // Optional for bitbucket/basic auth
            //     'allowed_hosts' => ['github.com', 'api.github.com', 'codeload.github.com'],
            // ],
        ],
        // Static HTTPS JSON plugin catalog feeds (papihost.plugin_registry/v1) for discovery & update checks
        'registries' => [],
        // Optional separate allowlist for registry.json feed hosts (defaults to allowed_zip_hosts when omitted)
        'allowed_registry_hosts' => [],
        // Optional outbound host allowlist for plugins declaring `http_outbound` (empty = any public HTTPS host via ProxySecurityGuard)
        'allowed_outbound_hosts' => [],
        // Named server-side secrets referenced by plugins via $ctx->getSecret('alias') (never stored in plugin settings)
        'plugin_secrets' => [
            // 'auth_session_secret' => getenv('PAPIHOST_PLUGIN_SECRET_AUTH_SESSION_SECRET') ?: '',
            // 'stripe_secret_key' => getenv('PAPIHOST_PLUGIN_SECRET_STRIPE_SECRET_KEY') ?: '',
            // 'stripe_webhook_secret' => getenv('PAPIHOST_PLUGIN_SECRET_STRIPE_WEBHOOK_SECRET') ?: '',
            // 'turnstile_secret' => getenv('PAPIHOST_PLUGIN_SECRET_TURNSTILE_SECRET') ?: '',
            // 'hcaptcha_secret' => getenv('PAPIHOST_PLUGIN_SECRET_HCAPTCHA_SECRET') ?: '',
        ],
    ],

    // Shared Multi-Agent Knowledge Base (Best Practices & Standards) & Feature Requests Hub
    // Defaults to zero-config SQLite (storage/data/hub.sqlite). Root admins may optionally bind
    // storage_driver => 'mariadb' to any alias registered in 'mariadb' above (reusing AES-256-GCM credentials).
    'hub' => [
        'enabled' => true,
        'storage_driver' => 'sqlite', // 'sqlite' (default) or 'mariadb'
        'sqlite_path' => $baseDir . '/storage/data/hub.sqlite',
        'mariadb_alias' => null,      // e.g. 'agent_hub' (must exist in MariaDbManager with allow_writes: true)
        'table_prefix' => 'hub_',     // Optional table prefix when sharing a MariaDB database
        'require_approval' => false,  // false = member posts go live as 'community'; true = held until verified
        'allow_collaborative_edits' => true, // Allow other members to publish new revisions with full audit history
        'max_standard_bytes' => 48 * 1024,
        'max_feature_bytes' => 16 * 1024,
        // v1.8.1 Allowlisted read-only GitHub public repo reader
        'github_reader_enabled' => true,
        'github_token' => getenv('GITHUB_TOKEN') ?: '', // Optional server-side token for higher GitHub API rate limits
        'github_cache_ttl_sec' => 300,                  // SQLite ETag cache TTL in seconds (30..86400)
        'github_allowed_repos' => [],                   // Optional 'owner/repo' allowlist (empty = any public repo)
        // v1.8.1 Redacted CI status ingest (POST /ci/ingest — fail-closed 503 when unset and no ci_ingest token exists)
        'ci_ingest_token' => getenv('PAPIHOST_CI_INGEST_TOKEN') ?: '',
        'ci_max_runs_per_project' => 50,
        'ci_retention_days' => 30,
    ],

    // Static multi-domain front-site registry (merged with dynamic domains.sqlite into config/domains.cache.php)
    'domains' => [
        // 'example.com' => [
        //     'app' => 'landing',
        //     'public_root' => $baseDir . '/site/example.com',
        //     'cache_public' => true,
        //     'workspace_member_id' => null,
        //     'aliases' => ['www.example.com'],
        // ],
    ],
];
