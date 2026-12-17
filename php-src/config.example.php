<?php
declare(strict_types=1);

/**
 * PapiHost PHP Shared Hosting Agent Configuration
 *
 * Copy this file to config.php on your target shared hosting server and set
 * strong random credentials generated from the PapiHost console.
 * Never commit config.php to public version control.
 */

return [
    // Public identifier sent in X-PapiHost-Key
    'api_key' => 'REPLACE_WITH_GENERATED_API_KEY',

    // 64-character hex secret used for HMAC-SHA256 request signatures
    'hmac_secret' => 'REPLACE_WITH_GENERATED_HMAC_SECRET',

    // Root directory the agent is allowed to manage (defaults to parent or public site folder)
    // Example for public_html/papihost-agent: dirname(__DIR__) manages public_html
    'site_root' => __DIR__ . '/site',

    // Internal directory for nonces, rate-limit counters, and audit logs
    'data_dir' => __DIR__ . '/.papihost-data',

    // Directory for automatic pre-write and pre-deploy backup snapshots
    'backup_dir' => __DIR__ . '/.papihost-backups',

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
        // Example SQLite: 'sqlite:' . __DIR__ . '/.papihost-data/app.sqlite'
        // Example MySQL:  'mysql:host=localhost;dbname=my_db;charset=utf8mb4'
        'dsn' => 'sqlite:' . __DIR__ . '/.papihost-data/app.sqlite',
        'username' => '',
        'password' => '',
    ],

    // Optional explicit PHP error log path (defaults to php.ini error_log if empty)
    'error_log_path' => '',

    // Allowlisted scheduled PHP scripts invokable via cron.php or API
    // Example: 'cache_cleanup' => __DIR__ . '/jobs/cleanup.php'
    'cron_jobs' => [],
];
