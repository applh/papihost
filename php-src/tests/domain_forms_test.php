<?php
declare(strict_types=1);

/**
 * PapiHost Domain Forms End-to-End & Adversarial Security CLI Test Suite.
 *
 * Run on any PHP 8.1+ environment:
 *   php php-src/tests/domain_forms_test.php
 */

require_once dirname(__DIR__) . '/bootstrap.php';

use PapiHost\Domains\DomainManager;
use PapiHost\Forms\FormBuilderPage;
use PapiHost\Forms\FormManager;
use PapiHost\Forms\FormRuntimeHandler;
use PapiHost\Forms\FormSchemaValidator;
use PapiHost\Security;

$passed = 0;
$failed = 0;

function assertTrue(bool $cond, string $label): void
{
    global $passed, $failed;
    if ($cond) {
        $passed++;
        echo "  [PASS] {$label}\n";
    } else {
        $failed++;
        echo "  [FAIL] {$label}\n";
    }
}

$tmpRoot = sys_get_temp_dir() . '/papihost_forms_test_' . bin2hex(random_bytes(4));
mkdir($tmpRoot . '/storage/data', 0750, true);
mkdir($tmpRoot . '/storage/domains', 0750, true);
mkdir($tmpRoot . '/storage/cache', 0750, true);
mkdir($tmpRoot . '/public/cache/public', 0750, true);
mkdir($tmpRoot . '/config', 0750, true);

$config = [
    'api_key' => 'test_key',
    'hmac_secret' => str_repeat('a', 64),
    'site_root' => $tmpRoot,
    'data_dir' => $tmpRoot . '/storage/data',
    'backup_dir' => $tmpRoot . '/storage/backups',
    'workspaces_dir' => $tmpRoot . '/storage/workspaces',
    'read_only' => false,
    'cache' => [
        'enabled' => true,
        'storage_dir' => $tmpRoot . '/storage/cache',
        'public_cache_dir' => $tmpRoot . '/public/cache/public',
        'domains_cache_file' => $tmpRoot . '/config/domains.cache.php',
        'sqlite_journal_mode' => 'DELETE',
    ],
    'domains_manager' => [
        'storage_dir' => $tmpRoot . '/storage/domains',
        'sqlite_path' => $tmpRoot . '/storage/data/domains.sqlite',
    ],
    'forms' => [
        'enabled' => true,
        'builder_enabled' => true,
        'email_aliases' => [
            'support' => 'support@example.org',
            'sales' => 'sales@example.org',
        ],
        'webhook_aliases' => [
            'crm_leads' => [
                'url' => 'https://hooks.example.org/leads',
                'secret' => 'whsec_test_123',
            ],
            'evil_ssrf' => [
                'url' => 'https://127.0.0.1/internal',
            ],
        ],
    ],
];

echo "1. Schema validation & adversarial rejection tests...\n";
$validSpec = FormSchemaValidator::getSchemaMetadata()['starter_template'];
$validSpec['public']['fields'][] = [
    'name' => 'topic',
    'type' => 'select',
    'label' => 'Topic',
    'required' => true,
    'options' => [
        ['value' => 'support', 'label' => 'Support'],
        ['value' => 'sales', 'label' => 'Sales'],
    ],
];
$validSpec['public']['fields'][] = [
    'name' => 'company',
    'type' => 'text',
    'label' => 'Company',
    'required' => true,
    'visible_when' => ['field' => 'topic', 'op' => 'eq', 'value' => 'sales'],
];
$validSpec['private']['actions'][] = ['type' => 'webhook', 'webhook_alias' => 'crm_leads', 'include_meta' => true];

$check = FormSchemaValidator::validate($validSpec);
assertTrue($check['valid'] === true, 'Valid starter + conditional form passes validation');
assertTrue(!isset($check['public_projection']['private']), 'Public projection strips private section completely');

// Reject raw email in send_email
$rawEmailSpec = $validSpec;
$rawEmailSpec['private']['actions'] = [['type' => 'send_email', 'to' => 'attacker@evil.com', 'to_alias' => 'support']];
assertTrue(FormSchemaValidator::validate($rawEmailSpec)['valid'] === false, 'Rejects raw email in send_email action');

// Reject raw URL in webhook
$rawUrlSpec = $validSpec;
$rawUrlSpec['private']['actions'] = [['type' => 'webhook', 'url' => 'https://evil.com', 'webhook_alias' => 'crm_leads']];
assertTrue(FormSchemaValidator::validate($rawUrlSpec)['valid'] === false, 'Rejects raw URL in webhook action');

// Reject open redirect
$openRedirectSpec = $validSpec;
$openRedirectSpec['private']['response'] = ['mode' => 'redirect', 'success_redirect' => 'https://evil.com/phish'];
assertTrue(FormSchemaValidator::validate($openRedirectSpec)['valid'] === false, 'Rejects external open redirect URL');
$openRedirectSpec['private']['response'] = ['mode' => 'redirect', 'success_redirect' => '//evil.com/phish'];
assertTrue(FormSchemaValidator::validate($openRedirectSpec)['valid'] === false, 'Rejects protocol-relative // redirect');

echo "2. ZIP archive .papihost/forms/ discovery + Proxy sync + Hybrid override tests...\n";
$security = new Security($config);
$dm = new DomainManager($security, $config);
$fm = new FormManager($security, $config, $dm);

// Register a zip_site domain with .papihost/forms/contact.json inside site.zip
$dm->upsertDomain(['host' => 'zipdemo.example.com', 'mode' => 'zip_site']);
$zipPath = $dm->resolveZipFilePath('zipdemo.example.com');
mkdir(dirname($zipPath), 0750, true);
$zip = new \ZipArchive();
$zip->open($zipPath, \ZipArchive::CREATE | \ZipArchive::OVERWRITE);
$zip->addFromString('index.html', '<html><body><papihost-form id="contact"></papihost-form></body></html>');
$zip->addFromString('.papihost/forms/contact.json', (string) json_encode($validSpec));
$zip->close();

$listZip = $fm->listDomainForms('zipdemo.example.com');
assertTrue($listZip['count'] === 1 && $listZip['forms'][0]['source'] === 'zip_site', 'Discovers .papihost/forms/contact.json directly from site.zip');

// Proxy domain sync using deterministic transport + DNS resolver
$dm->upsertDomain([
    'host' => 'proxydemo.example.com',
    'mode' => 'proxy',
    'proxy_target_url' => 'https://origin.example.org',
]);
$syncRes = $fm->syncDomainForms(
    'proxydemo.example.com',
    ['contact'],
    static fn(string $h): array => ['93.184.216.34'],
    static fn(string $u): array => ['status' => 200, 'body' => (string) json_encode($validSpec)]
);
assertTrue(count($syncRes['synced']) === 1, 'Syncs form JSON safely from proxy source site');

echo "3. Public runtime endpoints (/_forms/runtime.js, /_forms/contact.json, /_forms/token, POST submit)...\n";
$sentMails = [];
$sentWebhooks = [];
$runtime = new FormRuntimeHandler(
    $config,
    $fm,
    static function (array $mail, string $actor) use (&$sentMails): array {
        $sentMails[] = ['mail' => $mail, 'actor' => $actor];
        return ['id' => 'mail_test_1'];
    },
    static function (string $url, string $host, int $port, string $ip, array $headers, string $body) use (&$sentWebhooks): array {
        $sentWebhooks[] = ['url' => $url, 'ip' => $ip, 'headers' => $headers, 'body' => $body];
        return ['status' => 200, 'ok' => true];
    },
    static fn(string $h): array => ['93.184.216.34']
);

$domainCfg = ['primary_host' => 'zipdemo.example.com', 'zip_file' => $zipPath];

$jsResp = $runtime->prepareResponse($domainCfg, 'zipdemo.example.com', '/_forms/runtime.js', ['REQUEST_METHOD' => 'GET']);
assertTrue($jsResp['status'] === 200 && str_contains($jsResp['body'], 'papihost-form'), 'Serves /_forms/runtime.js Web Component');

$pubResp = $runtime->prepareResponse($domainCfg, 'zipdemo.example.com', '/_forms/contact.json', ['REQUEST_METHOD' => 'GET']);
$pubJson = json_decode($pubResp['body'], true);
assertTrue($pubResp['status'] === 200 && !isset($pubJson['private']) && isset($pubJson['public']['fields']), 'GET /_forms/contact.json strips private instructions');

// Token issued 5 seconds ago to satisfy min_submit_sec = 2
$validToken = $runtime->mintSubmitToken('zipdemo.example.com', 'contact', time() - 5);
$tooFastToken = $runtime->mintSubmitToken('zipdemo.example.com', 'contact', time());

// Reject cross-origin submit
$corsResp = $runtime->prepareResponse(
    $domainCfg,
    'zipdemo.example.com',
    '/_forms/contact/submit',
    ['REQUEST_METHOD' => 'POST', 'HTTP_ORIGIN' => 'https://evil.example.net', 'HTTP_ACCEPT' => 'application/json'],
    [],
    ['_token' => $validToken, 'full_name' => 'Ada', 'email' => 'ada@example.com', 'message' => 'Hello world testing!', 'topic' => 'support']
);
assertTrue($corsResp['status'] === 403, 'Blocks cross-origin form POST');

// Reject honeypot fill
$hpResp = $runtime->prepareResponse(
    $domainCfg,
    'zipdemo.example.com',
    '/_forms/contact/submit',
    ['REQUEST_METHOD' => 'POST', 'HTTP_ORIGIN' => 'https://zipdemo.example.com', 'HTTP_ACCEPT' => 'application/json'],
    [],
    ['_token' => $validToken, '_hp_field' => 'bot-spam', 'full_name' => 'Ada', 'email' => 'ada@example.com', 'message' => 'Hello world testing!', 'topic' => 'support']
);
assertTrue($hpResp['status'] === 422, 'Rejects filled honeypot field');

// Reject instant submission (< min_submit_sec)
$fastResp = $runtime->prepareResponse(
    $domainCfg,
    'zipdemo.example.com',
    '/_forms/contact/submit',
    ['REQUEST_METHOD' => 'POST', 'HTTP_ORIGIN' => 'https://zipdemo.example.com', 'HTTP_ACCEPT' => 'application/json'],
    [],
    ['_token' => $tooFastToken, 'full_name' => 'Ada', 'email' => 'ada@example.com', 'message' => 'Hello world testing!', 'topic' => 'support']
);
assertTrue($fastResp['status'] === 403, 'Rejects instant bot submission violating min_submit_sec');

// Valid submission with topic=support -> hidden conditional field "company" is NOT required
$okResp = $runtime->prepareResponse(
    $domainCfg,
    'zipdemo.example.com',
    '/_forms/contact/submit',
    ['REQUEST_METHOD' => 'POST', 'HTTP_ORIGIN' => 'https://zipdemo.example.com', 'HTTP_ACCEPT' => 'application/json', 'REMOTE_ADDR' => '198.51.100.10'],
    [],
    ['_token' => $validToken, 'full_name' => 'Ada Lovelace', 'email' => 'ada@example.com', 'message' => 'Hello PapiHost forms engine!', 'topic' => 'support']
);
assertTrue($okResp['status'] === 200, 'Accepts valid submission when conditional required field is hidden');
assertTrue(count($sentMails) === 1 && $sentMails[0]['mail']['to'] === 'support@example.org', 'Dispatches email strictly to configured alias');
assertTrue(count($sentWebhooks) === 1 && isset($sentWebhooks[0]['headers']['X-PapiHost-Form-Signature']), 'Dispatches HMAC-signed pinned webhook');

// Conditional required field enforced when visible (topic=sales without company)
$condFailResp = $runtime->prepareResponse(
    $domainCfg,
    'zipdemo.example.com',
    '/_forms/contact/submit',
    ['REQUEST_METHOD' => 'POST', 'HTTP_ORIGIN' => 'https://zipdemo.example.com', 'HTTP_ACCEPT' => 'application/json', 'REMOTE_ADDR' => '198.51.100.11'],
    [],
    ['_token' => $validToken, 'full_name' => 'Ada Lovelace', 'email' => 'ada@example.com', 'message' => 'Enterprise quote request!', 'topic' => 'sales']
);
$condFailJson = json_decode($condFailResp['body'], true);
assertTrue($condFailResp['status'] === 422 && isset($condFailJson['field_errors']['company']), 'Enforces conditional required field when visible_when matches');

// Verify per-domain SQLite persistence
$subs = $fm->listSubmissions('zipdemo.example.com', 'contact');
assertTrue($subs['total'] === 1 && ($subs['submissions'][0]['values']['email'] ?? '') === 'ada@example.com', 'Persists submission in per-domain forms.sqlite');

// Verify FormBuilderPage builds valid HTML
$builderHtml = (new FormBuilderPage($config))->buildHtml();
assertTrue(str_contains($builderHtml, 'PapiHost Form Builder'), 'Standalone PHP FormBuilderPage renders cleanly');

// Verify DomainZipService detected_forms recognition & nested <zip_docroot>/.papihost/forms/ discovery
echo "4. ZIP inspection detected_forms & nested zip_docroot form discovery tests...\n";
$nestedZipPath = $tmpRoot . '/storage/domains/nested_sample.zip';
$nestedSpec = $validSpec;
$nestedSpec['id'] = 'waitlist';
$nestedSpec['public']['title'] = 'Nested Waitlist';

$nz = new ZipArchive();
$nz->open($nestedZipPath, ZipArchive::CREATE | ZipArchive::OVERWRITE);
$nz->addFromString('sites/promo/index.html', '<html><body><papihost-form id="waitlist"></papihost-form></body></html>');
$nz->addFromString('sites/promo/.papihost/forms/waitlist.json', json_encode($nestedSpec));
$nz->addFromString('.papihost/forms/evil.php', '<?php echo 1;');
$nz->close();

$inspected = $dm->zipService()->inspectZipFolders($nestedZipPath);
assertTrue(($inspected['detected_forms_count'] ?? 0) === 1, 'DomainZipService recognizes nested .papihost/forms/*.json');
assertTrue(($inspected['skipped_dotfiles_count'] ?? 99) === 0, 'Valid .papihost/forms/*.json does not trigger dotfile warning');
assertTrue(($inspected['skipped_executables_count'] ?? 0) === 1, 'Executable .php inside .papihost/forms/ is still blocked');
assertTrue(($inspected['detected_forms'][0]['valid'] ?? false) === true && ($inspected['detected_forms'][0]['docroot'] ?? '') === 'sites/promo', 'Detected form reports valid schema and docroot');

$nestedIds = $fm->discoverZipFormIds($nestedZipPath, 'sites/promo');
assertTrue($nestedIds === ['waitlist'], 'FormManager discovers forms under <zip_docroot>/.papihost/forms/');

$nestedRuntimeResp = $runtime->prepareResponse(
    ['primary_host' => 'nested.example.com', 'zip_file' => $nestedZipPath, 'zip_docroot' => 'sites/promo'],
    'nested.example.com',
    '/_forms/waitlist.json',
    ['REQUEST_METHOD' => 'GET']
);
assertTrue($nestedRuntimeResp['status'] === 200 && str_contains($nestedRuntimeResp['body'], 'Nested Waitlist'), 'FormRuntimeHandler serves form resolved from nested zip_docroot');

// Cleanup domain removes forms.sqlite and form files
$dm->deleteDomain('zipdemo.example.com');
assertTrue(!is_file($tmpRoot . '/storage/domains/zipdemo.example.com/forms.sqlite'), 'Deleting domain cleans up per-domain forms.sqlite');

echo "\nResults: {$passed} passed, {$failed} failed.\n";
exit($failed > 0 ? 1 : 0);

