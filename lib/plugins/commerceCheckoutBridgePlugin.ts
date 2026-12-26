import type { PluginManifest } from '../pluginManifest';
import { createPluginDefinition } from './types';

export const commerceCheckoutBridgeManifest: PluginManifest = {
  schema_version: '1.0',
  slug: 'commerce-checkout-bridge',
  name: 'Commerce & Stripe Checkout Bridge',
  version: '1.0.0',
  description:
    'Server-side SKU catalog, hosted Stripe Checkout session creation via SSRF-guarded outbound HTTP, HMAC-verified webhook fulfillment, and SQLite order ledger.',
  author: 'PapiHost Core',
  license: 'MIT',
  min_php: '8.1',
  entry: 'plugin.php',
  capabilities: ['storage_sqlite', 'http_routes', 'http_outbound', 'mail_send', 'secret_ref', 'mcp_tools'],
  hooks: [],
  routes: [
    { method: 'GET', path: '/catalog', public: true },
    { method: 'POST', path: '/checkout', public: true },
    { method: 'POST', path: '/webhook', public: true },
    { method: 'GET', path: '/orders', public: false },
  ],
  mcp_tools: [
    {
      name: 'plugin_commerce_checkout_bridge_upsert_sku',
      description: 'Create or update a sellable SKU with server-authoritative unit price in cents.',
      read_only: false,
    },
    {
      name: 'plugin_commerce_checkout_bridge_orders',
      description: 'List paid and pending customer orders recorded in the SQLite ledger.',
      read_only: true,
    },
  ],
  settings_schema: [
    {
      key: 'currency',
      label: 'Default Currency (ISO 4217)',
      type: 'select',
      description: 'Currency used for checkout sessions.',
      options: ['usd', 'eur', 'gbp'],
      default: 'eur',
    },
    {
      key: 'success_path',
      label: 'Checkout Success Path',
      type: 'string',
      description: 'Relative path redirected to after successful payment.',
      default: '/checkout/success',
    },
    {
      key: 'cancel_path',
      label: 'Checkout Cancel Path',
      type: 'string',
      description: 'Relative path redirected to when a buyer cancels checkout.',
      default: '/checkout/cancel',
    },
    {
      key: 'stripe_secret_alias',
      label: 'Stripe API Key Secret Alias',
      type: 'string',
      description: 'Key name in config.php plugins.plugin_secrets for Stripe secret key.',
      default: 'stripe_secret_key',
    },
    {
      key: 'webhook_secret_alias',
      label: 'Stripe Webhook Secret Alias',
      type: 'string',
      description: 'Key name in config.php plugins.plugin_secrets for webhook HMAC verification.',
      default: 'stripe_webhook_secret',
    },
    {
      key: 'send_receipt_email',
      label: 'Send Email Receipt on Payment',
      type: 'boolean',
      description: 'Deliver an order confirmation email via MailService when a webhook marks an order paid.',
      default: true,
    },
  ],
  default_settings: {
    currency: 'eur',
    success_path: '/checkout/success',
    cancel_path: '/checkout/cancel',
    stripe_secret_alias: 'stripe_secret_key',
    webhook_secret_alias: 'stripe_webhook_secret',
    send_receipt_email: true,
  },
};

const commerceCheckoutBridgePhp = `<?php
declare(strict_types=1);

use PapiHost\\Plugins\\PluginContext;

return static function (PluginContext $ctx): void {
    $initDb = static function (PluginContext $c): \\PDO {
        $pdo = $c->getSqlite();
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS commerce_skus ('
            . 'sku TEXT PRIMARY KEY,'
            . 'name TEXT NOT NULL,'
            . 'description TEXT NOT NULL DEFAULT "",'
            . 'price_cents INTEGER NOT NULL,'
            . 'currency TEXT NOT NULL DEFAULT "eur",'
            . 'active INTEGER NOT NULL DEFAULT 1,'
            . 'updated_at TEXT NOT NULL)'
        );
        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS commerce_orders ('
            . 'id INTEGER PRIMARY KEY AUTOINCREMENT,'
            . 'provider_event_id TEXT UNIQUE,'
            . 'session_id TEXT UNIQUE,'
            . 'sku TEXT NOT NULL,'
            . 'quantity INTEGER NOT NULL DEFAULT 1,'
            . 'amount_cents INTEGER NOT NULL,'
            . 'currency TEXT NOT NULL,'
            . 'customer_email TEXT NOT NULL DEFAULT "",'
            . 'status TEXT NOT NULL DEFAULT "pending",'
            . 'created_at TEXT NOT NULL,'
            . 'paid_at TEXT)'
        );
        return $pdo;
    };

    $ctx->route('GET', '/catalog', static function (array $req, PluginContext $c) use ($initDb): array {
        $pdo = $initDb($c);
        $rows = $pdo->query('SELECT sku, name, description, price_cents, currency FROM commerce_skus WHERE active = 1 ORDER BY sku ASC')->fetchAll();
        return ['ok' => true, 'count' => count($rows), 'items' => $rows];
    }, true);

    $ctx->route('POST', '/checkout', static function (array $req, PluginContext $c) use ($initDb): array {
        $body = json_decode((string) ($req['body'] ?? ''), true);
        if (!is_array($body)) {
            return ['status' => 400, 'body' => ['ok' => false, 'error' => 'Invalid JSON payload.']];
        }
        $sku = trim((string) ($body['sku'] ?? ''));
        $qty = max(1, min(50, (int) ($body['quantity'] ?? 1)));
        $email = strtolower(trim((string) ($body['customer_email'] ?? '')));

        $pdo = $initDb($c);
        $stmt = $pdo->prepare('SELECT sku, name, description, price_cents, currency, active FROM commerce_skus WHERE sku = :s AND active = 1 LIMIT 1');
        $stmt->execute([':s' => $sku]);
        $item = $stmt->fetch();
        if (!is_array($item)) {
            return ['status' => 404, 'body' => ['ok' => false, 'error' => 'SKU not found or inactive.']];
        }

        $apiKeyAlias = trim((string) $c->getSetting('stripe_secret_alias', 'stripe_secret_key'));
        $stripeKey = $c->getSecret($apiKeyAlias);
        if ($stripeKey === null) {
            return ['status' => 503, 'body' => ['ok' => false, 'error' => 'Payment gateway secret alias is not configured in config.php.']];
        }

        $host = strtolower(trim((string) ($req['host'] ?? $c->currentDomain() ?? 'example.com')));
        $successPath = '/' . ltrim((string) $c->getSetting('success_path', '/checkout/success'), '/');
        $cancelPath = '/' . ltrim((string) $c->getSetting('cancel_path', '/checkout/cancel'), '/');

        $formFields = [
            'mode' => 'payment',
            'success_url' => 'https://' . $host . $successPath . '?session_id={CHECKOUT_SESSION_ID}',
            'cancel_url' => 'https://' . $host . $cancelPath,
            'line_items[0][quantity]' => (string) $qty,
            'line_items[0][price_data][currency]' => strtolower((string) $item['currency']),
            'line_items[0][price_data][unit_amount]' => (string) ((int) $item['price_cents']),
            'line_items[0][price_data][product_data][name]' => (string) $item['name'],
            'metadata[sku]' => (string) $item['sku'],
            'metadata[quantity]' => (string) $qty,
        ];
        if ($email !== '' && filter_var($email, FILTER_VALIDATE_EMAIL) !== false) {
            $formFields['customer_email'] = $email;
        }

        $resp = $c->httpRequest('POST', 'https://api.stripe.com/v1/checkout/sessions', [
            'headers' => [
                'Authorization' => 'Bearer ' . $stripeKey,
                'Content-Type' => 'application/x-www-form-urlencoded',
            ],
            'body' => http_build_query($formFields),
            'timeout' => 12,
        ]);

        $decoded = json_decode($resp['body'], true);
        if ($resp['status'] < 200 || $resp['status'] >= 300 || !is_array($decoded) || empty($decoded['url'])) {
            return ['status' => 502, 'body' => ['ok' => false, 'error' => 'Unable to create checkout session with payment provider.']];
        }

        $sessionId = (string) ($decoded['id'] ?? ('cs_' . bin2hex(random_bytes(8))));
        $amountTotal = (int) $item['price_cents'] * $qty;
        $pdo->prepare(
            'INSERT OR IGNORE INTO commerce_orders (session_id, sku, quantity, amount_cents, currency, customer_email, status, created_at) '
            . 'VALUES (:sid, :sku, :qty, :amt, :cur, :em, "pending", :ts)'
        )->execute([
            ':sid' => $sessionId,
            ':sku' => (string) $item['sku'],
            ':qty' => $qty,
            ':amt' => $amountTotal,
            ':cur' => strtolower((string) $item['currency']),
            ':em' => $email,
            ':ts' => gmdate('c'),
        ]);

        return [
            'status' => 200,
            'body' => [
                'ok' => true,
                'session_id' => $sessionId,
                'checkout_url' => (string) $decoded['url'],
            ],
        ];
    }, true);

    $ctx->route('POST', '/webhook', static function (array $req, PluginContext $c) use ($initDb): array {
        $rawBody = is_string($req['body'] ?? null) ? $req['body'] : '';
        $headers = is_array($req['headers'] ?? null) ? $req['headers'] : [];
        $sigHeader = (string) ($headers['stripe-signature'] ?? '');

        $whAlias = trim((string) $c->getSetting('webhook_secret_alias', 'stripe_webhook_secret'));
        $whSecret = $c->getSecret($whAlias);
        if ($whSecret === null) {
            return ['status' => 503, 'body' => ['ok' => false, 'error' => 'Webhook signing secret is not configured.']];
        }

        // Verify Stripe t=...,v1=... HMAC-SHA256 signature with 5-minute replay window
        $timestamp = '';
        $signatures = [];
        foreach (explode(',', $sigHeader) as $part) {
            $kv = explode('=', trim($part), 2);
            if (count($kv) === 2) {
                if ($kv[0] === 't') {
                    $timestamp = $kv[1];
                } elseif ($kv[0] === 'v1') {
                    $signatures[] = $kv[1];
                }
            }
        }
        if ($timestamp === '' || !ctype_digit($timestamp) || abs(time() - (int) $timestamp) > 300 || $signatures === []) {
            return ['status' => 400, 'body' => ['ok' => false, 'error' => 'Invalid or expired webhook signature header.']];
        }

        $expectedSig = hash_hmac('sha256', $timestamp . '.' . $rawBody, $whSecret);
        $validSig = false;
        foreach ($signatures as $candidate) {
            if (hash_equals($expectedSig, $candidate)) {
                $validSig = true;
                break;
            }
        }
        if (!$validSig) {
            return ['status' => 401, 'body' => ['ok' => false, 'error' => 'Webhook signature verification failed.']];
        }

        $event = json_decode($rawBody, true);
        if (!is_array($event)) {
            return ['status' => 400, 'body' => ['ok' => false, 'error' => 'Malformed webhook JSON.']];
        }

        $eventId = trim((string) ($event['id'] ?? ''));
        $type = trim((string) ($event['type'] ?? ''));
        if ($type !== 'checkout.session.completed') {
            return ['status' => 200, 'body' => ['ok' => true, 'ignored' => $type]];
        }

        $obj = is_array($event['data']['object'] ?? null) ? $event['data']['object'] : [];
        $sessionId = trim((string) ($obj['id'] ?? ''));
        $email = strtolower(trim((string) ($obj['customer_details']['email'] ?? $obj['customer_email'] ?? '')));
        $sku = trim((string) ($obj['metadata']['sku'] ?? 'unknown'));
        $qty = max(1, (int) ($obj['metadata']['quantity'] ?? 1));
        $amount = max(0, (int) ($obj['amount_total'] ?? 0));
        $currency = strtolower(trim((string) ($obj['currency'] ?? $c->getSetting('currency', 'eur'))));

        $pdo = $initDb($c);
        $now = gmdate('c');

        // Idempotency check by event ID
        if ($eventId !== '') {
            $dup = $pdo->prepare('SELECT id FROM commerce_orders WHERE provider_event_id = :eid LIMIT 1');
            $dup->execute([':eid' => $eventId]);
            if ($dup->fetch()) {
                return ['status' => 200, 'body' => ['ok' => true, 'duplicate' => true]];
            }
        }

        $upd = $pdo->prepare(
            'UPDATE commerce_orders SET status = "paid", provider_event_id = :eid, customer_email = CASE WHEN :em <> "" THEN :em2 ELSE customer_email END, paid_at = :paid '
            . 'WHERE session_id = :sid'
        );
        $upd->execute([':eid' => $eventId !== '' ? $eventId : null, ':em' => $email, ':em2' => $email, ':paid' => $now, ':sid' => $sessionId]);

        if ($upd->rowCount() === 0) {
            $pdo->prepare(
                'INSERT INTO commerce_orders (provider_event_id, session_id, sku, quantity, amount_cents, currency, customer_email, status, created_at, paid_at) '
                . 'VALUES (:eid, :sid, :sku, :qty, :amt, :cur, :em, "paid", :ts, :ts)'
            )->execute([
                ':eid' => $eventId !== '' ? $eventId : null,
                ':sid' => $sessionId !== '' ? $sessionId : ('ev_' . bin2hex(random_bytes(6))),
                ':sku' => $sku,
                ':qty' => $qty,
                ':amt' => $amount,
                ':cur' => $currency,
                ':em' => $email,
                ':ts' => $now,
            ]);
        }

        if ((bool) $c->getSetting('send_receipt_email', true) && $email !== '' && filter_var($email, FILTER_VALIDATE_EMAIL) !== false) {
            try {
                $formattedAmount = number_format($amount / 100, 2) . ' ' . strtoupper($currency);
                $c->sendMail([
                    'to' => $email,
                    'subject' => 'Order confirmed: ' . $sku,
                    'text' => "Thank you for your order!\\n\\nSKU: {$sku}\\nQuantity: {$qty}\\nTotal Paid: {$formattedAmount}\\nReference: {$sessionId}",
                ]);
            } catch (\\Throwable) {
                // Never fail webhook acknowledgement on email delivery hiccup
            }
        }

        return ['status' => 200, 'body' => ['ok' => true, 'fulfilled' => true, 'session_id' => $sessionId]];
    }, true);

    $ctx->route('GET', '/orders', static function (array $req, PluginContext $c) use ($initDb): array {
        $pdo = $initDb($c);
        $rows = $pdo->query('SELECT id, session_id, sku, quantity, amount_cents, currency, customer_email, status, created_at, paid_at FROM commerce_orders ORDER BY id DESC LIMIT 100')->fetchAll();
        return ['ok' => true, 'count' => count($rows), 'orders' => $rows];
    }, false);

    $ctx->registerMcpTool(
        'plugin_commerce_checkout_bridge_upsert_sku',
        'Create or update a product SKU with server-side authoritative price in cents.',
        [
            'type' => 'object',
            'properties' => [
                'sku' => ['type' => 'string'],
                'name' => ['type' => 'string'],
                'description' => ['type' => 'string'],
                'price_cents' => ['type' => 'integer'],
                'currency' => ['type' => 'string', 'enum' => ['usd', 'eur', 'gbp']],
                'active' => ['type' => 'boolean'],
            ],
            'required' => ['sku', 'name', 'price_cents'],
        ],
        static function (array $args, PluginContext $c) use ($initDb): array {
            $sku = preg_replace('/[^A-Za-z0-9._-]/', '', trim((string) ($args['sku'] ?? '')));
            $price = (int) ($args['price_cents'] ?? 0);
            if (!is_string($sku) || $sku === '' || $price < 50) {
                return ['ok' => false, 'error' => 'Provide a valid SKU and price_cents >= 50.'];
            }
            $currency = strtolower(trim((string) ($args['currency'] ?? $c->getSetting('currency', 'eur'))));
            if (!in_array($currency, ['usd', 'eur', 'gbp'], true)) {
                $currency = 'eur';
            }
            $pdo = $initDb($c);
            $stmt = $pdo->prepare(
                'INSERT INTO commerce_skus (sku, name, description, price_cents, currency, active, updated_at) '
                . 'VALUES (:sku, :name, :desc, :price, :cur, :act, :ts) '
                . 'ON CONFLICT(sku) DO UPDATE SET name=excluded.name, description=excluded.description, price_cents=excluded.price_cents, currency=excluded.currency, active=excluded.active, updated_at=excluded.updated_at'
            );
            $stmt->execute([
                ':sku' => $sku,
                ':name' => substr(trim((string) $args['name']), 0, 120),
                ':desc' => substr(trim((string) ($args['description'] ?? '')), 0, 400),
                ':price' => $price,
                ':cur' => $currency,
                ':act' => array_key_exists('active', $args) ? (!empty($args['active']) ? 1 : 0) : 1,
                ':ts' => gmdate('c'),
            ]);
            return ['ok' => true, 'sku' => $sku, 'price_cents' => $price, 'currency' => $currency];
        },
        false
    );

    $ctx->registerMcpTool(
        'plugin_commerce_checkout_bridge_orders',
        'Inspect recent orders stored in the SQLite commerce ledger.',
        [
            'type' => 'object',
            'properties' => [
                'status' => ['type' => 'string', 'enum' => ['pending', 'paid']],
                'limit' => ['type' => 'integer'],
            ],
        ],
        static function (array $args, PluginContext $c) use ($initDb): array {
            $pdo = $initDb($c);
            $limit = max(1, min(200, (int) ($args['limit'] ?? 50)));
            if (!empty($args['status']) && in_array((string) $args['status'], ['pending', 'paid'], true)) {
                $stmt = $pdo->prepare('SELECT * FROM commerce_orders WHERE status = :s ORDER BY id DESC LIMIT ' . $limit);
                $stmt->execute([':s' => (string) $args['status']]);
                $rows = $stmt->fetchAll();
            } else {
                $rows = $pdo->query('SELECT * FROM commerce_orders ORDER BY id DESC LIMIT ' . $limit)->fetchAll();
            }
            return ['ok' => true, 'count' => count($rows), 'orders' => $rows];
        },
        true
    );
};
`;

export const commerceCheckoutBridgePlugin = createPluginDefinition(
  'commerce-checkout-bridge',
  'commerce',
  'Server-authoritative SKU catalog, Stripe Checkout session creation via SSRF-guarded HTTP, HMAC webhook verification, and SQLite order ledger.',
  ['Server-side SKU pricing in SQLite', 'HMAC-SHA256 webhook verification', 'Automated MailService order receipts'],
  'Configure stripe_secret_key & stripe_webhook_secret in plugins.plugin_secrets, upsert a SKU via MCP, and inspect GET /_plugins/commerce-checkout-bridge/catalog.',
  commerceCheckoutBridgeManifest,
  commerceCheckoutBridgePhp,
  `# Commerce & Stripe Checkout Bridge\n\nManages server-authoritative SKUs in isolated SQLite storage, creates hosted Stripe Checkout sessions using \`secret_ref\` + \`http_outbound\`, verifies incoming webhooks with HMAC-SHA256 + replay window, and sends receipts via \`mail_send\`.\n\n## Routes\n- \`GET /_plugins/commerce-checkout-bridge/catalog\` (public)\n- \`POST /_plugins/commerce-checkout-bridge/checkout\` (public)\n- \`POST /_plugins/commerce-checkout-bridge/webhook\` (public)\n- \`GET /_plugins/commerce-checkout-bridge/orders\` (admin)\n\n## MCP Tools\n- \`plugin_commerce_checkout_bridge_upsert_sku\` (write)\n- \`plugin_commerce_checkout_bridge_orders\` (read-only)\n`
);
