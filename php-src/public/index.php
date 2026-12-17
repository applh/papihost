<?php
declare(strict_types=1);

/**
 * PapiHost Shared Hosting Entry Point (Document Root)
 *
 * Serves a minimal locked-down status confirmation page for direct browser visits.
 * All management operations require signed HMAC-SHA256 requests to /api.php.
 */

require_once dirname(__DIR__) . '/bootstrap.php';

header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('Referrer-Policy: no-referrer');

$configured = PapiHost\isConfigured();
?>
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>PapiHost Agent</title>
  <style>
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #f8fafc;
      color: #0f172a;
      display: flex;
      min-height: 100vh;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .panel {
      max-width: 480px;
      width: 100%;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 28px;
    }
    h1 {
      margin: 0 0 8px 0;
      font-size: 18px;
      font-weight: 600;
    }
    p {
      margin: 0 0 16px 0;
      font-size: 14px;
      line-height: 1.55;
      color: #475569;
    }
    .meta {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      color: #334155;
      background: #f1f5f9;
      padding: 12px;
      border-radius: 6px;
      line-height: 1.6;
    }
  </style>
</head>
<body>
  <main class="panel">
    <h1>PapiHost Shared Hosting Agent</h1>
    <p>
      This public document root accepts authenticated HMAC-SHA256 API requests from your PapiHost
      control plane and connected MCP agents. Configuration, core classes, and runtime storage live
      outside <code>public/</code>.
    </p>
    <div class="meta">
      Status: <?php echo $configured ? 'Configured (API active at /api.php)' : 'Pending setup (create config/config.php)'; ?><br />
      Runtime: PHP <?php echo htmlspecialchars(PHP_MAJOR_VERSION . '.' . PHP_MINOR_VERSION, ENT_QUOTES, 'UTF-8'); ?>
    </div>
  </main>
</body>
</html>
