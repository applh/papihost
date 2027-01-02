import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  buildAgentBootstrapFiles,
  buildAgentUpgradeFiles,
  buildPhpSrcZip,
  classifyPhpSrcExposure,
  generateConfigPhpContent,
  isAllowedAgentRuntimePath,
  listPhpSrcFiles,
  readPhpSrcFile,
} from './phpSrc';
import { PHP_MCP_TOOLS } from '../../components/papihost/mcpDocsData';
import { WORKSPACE_DISALLOWED_UPLOAD_EXTENSIONS } from './mcpProtocol';
import { stripPhpCommentsAndStrings } from '../pluginManifest';

test('public/ document root contains ONLY minimal index.php, .htaccess front controller, and hardened public cache .htaccess', () => {
  const files = listPhpSrcFiles();
  const publicPaths = files.filter((f) => f.exposure === 'public').map((f) => f.path);

  assert.deepEqual(publicPaths, [
    'public/.htaccess',
    'public/cache/public/.htaccess',
    'public/index.php',
  ]);
});

test('confidential and internal files are organized outside public/ and legacy root files are removed', () => {
  const files = listPhpSrcFiles();
  const allPaths = new Set(files.map((f) => f.path));

  // Required private files outside public/
  const expectedPrivate = [
    'README.md',
    'bin/cron.php',
    'bootstrap.php',
    'config/.htaccess',
    'config/config.example.php',
    'src/Application.php',
    'src/Cache/CacheConfig.php',
    'src/Cache/CacheException.php',
    'src/Cache/CacheNotFoundException.php',
    'src/Cache/CacheSecurityException.php',
    'src/Cache/DomainRegistry.php',
    'src/Cache/SafePath.php',
    'src/ContactMailer.php',
    'src/DatabaseManager.php',
    'src/Deployer.php',
    'src/FileManager.php',
    'src/FrontController.php',
    'src/LandingPage.php',
    'src/MailService.php',
    'src/McpServer.php',
    'src/MemberManager.php',
    'src/Security.php',
    'src/SeoControl.php',
    'src/SystemInspector.php',
    'src/WorkspaceManager.php',
    'storage/.htaccess',
    'tests/sprint1_test.php',
  ];

  for (const rel of expectedPrivate) {
    assert.ok(allPaths.has(rel), `Expected private file missing: ${rel}`);
    assert.equal(classifyPhpSrcExposure(rel), 'private');
  }

  // Legacy root files must no longer exist at php-src root
  for (const legacy of ['.htaccess', 'api.php', 'config.example.php', 'cron.php', 'index.php']) {
    assert.equal(allPaths.has(legacy), false, `Legacy root file should be removed: ${legacy}`);
  }
});

test('public/index.php is minimal and FrontController + LandingPage handle all routes outside public/', () => {
  const indexPhp = readPhpSrcFile('public/index.php');
  const publicHtaccess = readPhpSrcFile('public/.htaccess');
  const frontController = readPhpSrcFile('src/FrontController.php');
  const landingPage = readPhpSrcFile('src/LandingPage.php');
  const mcpServerPhp = readPhpSrcFile('src/McpServer.php');
  const contactMailer = readPhpSrcFile('src/ContactMailer.php');
  const seoControl = readPhpSrcFile('src/SeoControl.php');
  const cronPhp = readPhpSrcFile('bin/cron.php');
  const configHtaccess = readPhpSrcFile('config/.htaccess');
  const storageHtaccess = readPhpSrcFile('storage/.htaccess');

  // No colliding PHP or static files in public/
  assert.equal(readPhpSrcFile('public/api.php'), null);
  assert.equal(readPhpSrcFile('public/mcp.php'), null);
  assert.equal(readPhpSrcFile('public/robots.txt'), null);
  assert.equal(readPhpSrcFile('public/sitemap.xml'), null);

  // public/index.php must stay minimal (bootstrap + FrontController only)
  assert.ok(indexPhp);
  assert.ok(indexPhp.content.includes("require_once dirname(__DIR__) . '/bootstrap.php';"));
  assert.ok(indexPhp.content.includes('(new PapiHost\\FrontController())->handle();'));
  assert.ok(indexPhp.content.split('\n').length <= 12, 'public/index.php should stay minimal');

  // FrontController routes /mcp, /api, /api/<action>, /robots.txt, /sitemap.xml, and / without legacy .php aliases
  assert.ok(frontController);
  assert.ok(frontController.content.includes('(new McpServer())->handleHttpRequest();'));
  assert.ok(frontController.content.includes('(new Application())->handleHttpRequest('));
  assert.ok(frontController.content.includes("$path === '/mcp'"));
  assert.ok(frontController.content.includes("$path === '/api'"));
  assert.equal(frontController.content.includes('/api.php'), false);
  assert.equal(frontController.content.includes('/mcp.php'), false);
  assert.ok(
    frontController.content.includes('(new SeoControl($config))->sendRobotsTxt($domainCfg, $reqHost, $seoRuntime);')
  );
  assert.ok(
    frontController.content.includes('(new SeoControl($config))->sendSitemapXml($domainCfg, $reqHost, $seoRuntime);')
  );
  assert.ok(frontController.content.includes('(new LandingPage())->render();'));

  // LandingPage outside public/ contains applh.com SEO & ecosystem showcases
  assert.ok(landingPage);
  assert.ok(landingPage.content.includes('applh.com'));
  assert.ok(landingPage.content.includes('https://fraise.ai.studio'));
  assert.ok(landingPage.content.includes('https://formations.ai.studio'));
  assert.ok(landingPage.content.includes('application/ld+json'));
  assert.ok(landingPage.content.includes('rel="canonical"'));
  assert.ok(landingPage.content.includes('new SeoControl()'));
  assert.equal(landingPage.content.includes('mailto:'), false);
  assert.equal(landingPage.content.includes('publicContactEmail'), false);

  assert.ok(mcpServerPhp && mcpServerPhp.content.includes('papihost-php-mcp'));
  assert.ok(mcpServerPhp.content.includes('authenticateMcpRequest()'));
  assert.ok(mcpServerPhp.content.includes('validateMcpOrigin()'));
  assert.ok(mcpServerPhp.content.includes('papihost_host_health'));
  assert.ok(seoControl && seoControl.content.includes('SEO_INDEXING_ENABLED'));
  assert.ok(seoControl.content.includes('noindex, nofollow'));
  assert.equal(seoControl.content.includes('/api.php'), false);
  assert.ok(seoControl.content.includes('Disallow: /api\\nDisallow: /api/\\nDisallow: /mcp'));
  assert.ok(contactMailer && contactMailer.content.includes("DEFAULT_EMAIL = 'contact@applh.com'"));
  assert.ok(contactMailer.content.includes('CONTACT_FROM_EMAIL'));
  assert.ok(contactMailer.content.includes('CONTACT_TO_EMAIL'));
  assert.ok(cronPhp && cronPhp.content.includes("PHP_SAPI !== 'cli'"));
  assert.ok(configHtaccess && configHtaccess.content.includes('Require all denied'));
  assert.ok(storageHtaccess && storageHtaccess.content.includes('Require all denied'));

  // Minimal IONOS-safe public/.htaccess
  assert.ok(publicHtaccess && publicHtaccess.content.includes('RewriteBase /'));
  assert.ok(publicHtaccess.content.includes('HTTP_AUTHORIZATION'));
  assert.ok(publicHtaccess.content.includes('RewriteRule ^ index.php [QSA,L]'));
  assert.equal(publicHtaccess.content.includes('ServerSignature'), false);
  assert.equal(publicHtaccess.content.includes('MultiViews'), false);
  assert.equal(publicHtaccess.content.includes('SetEnvIfNoCase ^X-PapiHost-'), false);
});

test('generateConfigPhpContent outputs private storage paths, contact routing defaults, and all site_root modes', () => {
  const isolated = generateConfigPhpContent({
    apiKey: 'pk_test1234',
    hmacSecret: 'secret_abc1234567890',
    siteRoot: 'self_site',
    readOnly: true,
    allowDbWrites: false,
  });

  assert.ok(isolated.includes('$baseDir = dirname(__DIR__);'));
  assert.ok(isolated.includes("'site_root' => $baseDir . '/site',"));
  assert.ok(isolated.includes("'data_dir' => $baseDir . '/storage/data',"));
  assert.ok(isolated.includes("'backup_dir' => $baseDir . '/storage/backups',"));
  assert.ok(isolated.includes("'workspaces_dir' => $baseDir . '/storage/workspaces',"));
  assert.ok(isolated.includes("'read_only' => true,"));
  assert.ok(isolated.includes("getenv('CONTACT_FROM_EMAIL')"));
  assert.ok(isolated.includes("'contact@applh.com'"));
  assert.ok(isolated.includes("'allow_bots' => false,"));
  assert.ok(isolated.includes("'rate_limit_per_hour' => 30,"));
  assert.ok(isolated.includes("'default_quota_bytes' => 25 * 1024 * 1024,"));
  assert.ok(isolated.includes("'allowed_zip_hosts' =>"));
  assert.ok(isolated.includes("'github.com'"));

  const customContact = generateConfigPhpContent({
    apiKey: 'pk_test1234',
    hmacSecret: 'secret_abc1234567890',
    siteRoot: 'public_html',
    contactFrom: 'noreply@applh.com',
    contactTo: 'founders@applh.com',
    seoIndexing: true,
    mailRateLimitPerHour: 60,
    mailAllowedDomains: ['applh.com', 'example.org'],
    workspaceQuotaMb: 50,
  });
  assert.ok(customContact.includes("'site_root' => dirname($baseDir) . '/public_html',"));
  assert.ok(customContact.includes("'noreply@applh.com'"));
  assert.ok(customContact.includes("'founders@applh.com'"));
  assert.ok(customContact.includes("'allow_bots' => true,"));
  assert.ok(customContact.includes("'rate_limit_per_hour' => 60,"));
  assert.ok(customContact.includes("'applh.com'"));
  assert.ok(customContact.includes("'example.org'"));
  assert.ok(customContact.includes("'default_quota_bytes' => 50 * 1024 * 1024,"));

  const parentDir = generateConfigPhpContent({
    apiKey: 'pk_test1234',
    hmacSecret: 'secret_abc1234567890',
    siteRoot: 'parent',
  });
  assert.ok(parentDir.includes("'site_root' => dirname($baseDir),"));
});

test('buildPhpSrcZip places generated config.php strictly inside config/ outside public/', async () => {
  const zipWithConfigBuf = await buildPhpSrcZip({
    apiKey: 'pk_1234567890ab',
    hmacSecret: 'abcdef0123456789abcdef0123456789',
    mcpToken: 'ph_mcp_direct_test_token_12345678',
    siteRoot: 'public_html',
    contactFrom: 'studio@applh.com',
    contactTo: 'contact@applh.com',
    mailAllowedDomains: ['applh.com'],
    workspaceQuotaMb: 40,
  });
  const zipWithConfig = await JSZip.loadAsync(zipWithConfigBuf);
  const entryNames = Object.keys(zipWithConfig.files);

  assert.ok(entryNames.includes('papihost-php/public/index.php'));
  assert.ok(entryNames.includes('papihost-php/public/.htaccess'));
  assert.equal(entryNames.includes('papihost-php/public/api.php'), false);
  assert.equal(entryNames.includes('papihost-php/public/mcp.php'), false);
  assert.equal(entryNames.includes('papihost-php/public/robots.txt'), false);
  assert.equal(entryNames.includes('papihost-php/public/sitemap.xml'), false);
  assert.ok(entryNames.includes('papihost-php/src/FrontController.php'));
  assert.ok(entryNames.includes('papihost-php/src/LandingPage.php'));
  assert.ok(entryNames.includes('papihost-php/src/ContactMailer.php'));
  assert.ok(entryNames.includes('papihost-php/src/MailService.php'));
  assert.ok(entryNames.includes('papihost-php/src/McpServer.php'));
  assert.ok(entryNames.includes('papihost-php/src/MemberManager.php'));
  assert.ok(entryNames.includes('papihost-php/src/WorkspaceManager.php'));
  assert.ok(entryNames.includes('papihost-php/config/config.php'));
  assert.ok(entryNames.includes('papihost-php/storage/data/'));
  assert.ok(entryNames.includes('papihost-php/storage/backups/'));
  assert.ok(entryNames.includes('papihost-php/storage/workspaces/'));
  assert.equal(entryNames.includes('papihost-php/config.php'), false);
  assert.equal(entryNames.includes('papihost-php/public/config.php'), false);

  const generatedConfig = await zipWithConfig.file('papihost-php/config/config.php')?.async('string');
  assert.ok(generatedConfig && generatedConfig.includes('pk_1234567890ab'));
  assert.ok(generatedConfig.includes('ph_mcp_direct_test_token_12345678'));
  assert.ok(generatedConfig.includes("getenv('PAPIHOST_MCP_TOKEN')"));
  assert.ok(generatedConfig.includes('studio@applh.com'));
  assert.ok(generatedConfig.includes("'applh.com'"));
  assert.ok(generatedConfig.includes("'default_quota_bytes' => 40 * 1024 * 1024,"));

  const zipWithoutConfigBuf = await buildPhpSrcZip();
  const zipWithoutConfig = await JSZip.loadAsync(zipWithoutConfigBuf);
  assert.equal(Boolean(zipWithoutConfig.file('papihost-php/config/config.php')), false);
});

test('buildAgentUpgradeFiles includes canonical runtime files with sha256 and excludes config, storage data, tests, and shell scripts', () => {
  const files = buildAgentUpgradeFiles();
  const paths = new Set(files.map((f) => f.path));

  assert.ok(paths.has('bootstrap.php'));
  assert.ok(paths.has('public/index.php'));
  assert.ok(paths.has('public/.htaccess'));
  assert.ok(paths.has('public/cache/public/.htaccess'));
  assert.equal(paths.has('public/api.php'), false);
  assert.equal(paths.has('public/mcp.php'), false);
  assert.ok(paths.has('src/FrontController.php'));
  assert.ok(paths.has('src/LandingPage.php'));
  assert.ok(paths.has('src/McpServer.php'));
  assert.ok(paths.has('src/Deployer.php'));
  assert.ok(paths.has('src/Application.php'));
  assert.ok(paths.has('src/Cache/CacheStore.php'));
  assert.ok(paths.has('src/Cache/PublicPageCache.php'));
  assert.ok(paths.has('bin/cron.php'));
  assert.ok(paths.has('bin/jobs/cache_gc.php'));
  assert.ok(paths.has('bin/jobs/cache_stats.php'));
  assert.equal(paths.has('config/config.php'), false);
  assert.equal(paths.has('bin/verify_ttfb.sh'), false);
  assert.equal(paths.has('tests/sprint1_test.php'), false);
  for (const file of files) {
    assert.equal(isAllowedAgentRuntimePath(file.path), true);
    assert.equal(file.path.startsWith('storage/data/'), false);
    assert.equal(file.path.startsWith('storage/backups/'), false);
    assert.equal(file.path.startsWith('storage/workspaces/'), false);
    assert.equal(file.path.startsWith('tests/'), false);
    assert.match(file.sha256, /^[a-f0-9]{64}$/);
  }

  // Step 1 bootstrap payload must contain strictly src/Deployer.php
  const bootstrapFiles = buildAgentBootstrapFiles();
  assert.equal(bootstrapFiles.length, 1);
  assert.equal(bootstrapFiles[0]?.path, 'src/Deployer.php');
  assert.match(bootstrapFiles[0]?.sha256 || '', /^[a-f0-9]{64}$/);
});

test('PHP runtime implements 3-tier RBAC, expiring admin roles, papihost_whoami, and SQLite-backed MCP tokens', () => {
  const memberManager = readPhpSrcFile('src/MemberManager.php');
  const security = readPhpSrcFile('src/Security.php');
  const application = readPhpSrcFile('src/Application.php');
  const mcpServer = readPhpSrcFile('src/McpServer.php');

  assert.ok(memberManager);
  assert.ok(memberManager.content.includes('role_expires_at'));
  assert.ok(memberManager.content.includes('CREATE TABLE IF NOT EXISTS mcp_tokens'));
  assert.ok(memberManager.content.includes('function grantAdminRole('));
  assert.ok(memberManager.content.includes('function revokeAdminRole('));
  assert.ok(memberManager.content.includes('function listTokens('));
  assert.ok(memberManager.content.includes('function createToken('));
  assert.ok(memberManager.content.includes('function revokeToken('));
  assert.ok(memberManager.content.includes('function authenticateMcpToken('));

  assert.ok(security);
  assert.ok(security.content.includes("'kind' => 'root_admin'"));
  assert.ok(security.content.includes('authenticateMcpToken('));
  assert.ok(security.content.includes('hasActiveTokens()'));

  assert.ok(application);
  assert.ok(application.content.includes("'members.grant_admin' =>"));
  assert.ok(application.content.includes("'members.revoke_admin' =>"));
  assert.ok(application.content.includes("'tokens.list' =>"));
  assert.ok(application.content.includes("'tokens.create' =>"));
  assert.ok(application.content.includes("'tokens.revoke' =>"));

  assert.ok(mcpServer);
  assert.ok(mcpServer.content.includes('ROOT_ADMIN_ONLY_TOOLS'));
  assert.ok(mcpServer.content.includes("'papihost_whoami'"));
  assert.ok(mcpServer.content.includes("'papihost_grant_member_admin'"));
  assert.ok(mcpServer.content.includes("'papihost_revoke_member_admin'"));
  assert.ok(mcpServer.content.includes("'papihost_list_php_tokens'"));
  assert.ok(mcpServer.content.includes("'papihost_create_php_token'"));
  assert.ok(mcpServer.content.includes("'papihost_revoke_php_token'"));
});

test('Sprint 1 PHP Cache subsystem files declare strict types, PapiHost\\Cache namespace, and security safeguards', () => {
  const cacheConfig = readPhpSrcFile('src/Cache/CacheConfig.php');
  const cacheException = readPhpSrcFile('src/Cache/CacheException.php');
  const cacheSecurityException = readPhpSrcFile('src/Cache/CacheSecurityException.php');
  const cacheNotFoundException = readPhpSrcFile('src/Cache/CacheNotFoundException.php');
  const safePath = readPhpSrcFile('src/Cache/SafePath.php');
  const domainRegistry = readPhpSrcFile('src/Cache/DomainRegistry.php');
  const publicCacheHtaccess = readPhpSrcFile('public/cache/public/.htaccess');
  const sprint1Test = readPhpSrcFile('tests/sprint1_test.php');

  for (const phpFile of [
    cacheConfig,
    cacheException,
    cacheSecurityException,
    cacheNotFoundException,
    safePath,
    domainRegistry,
  ]) {
    assert.ok(phpFile);
    assert.ok(phpFile.content.includes('declare(strict_types=1);'));
    assert.ok(phpFile.content.includes('namespace PapiHost\\Cache;'));
  }

  assert.ok(cacheConfig);
  assert.ok(cacheConfig.content.includes("DEFAULT_SQLITE_JOURNAL_MODE = 'DELETE'"));
  assert.ok(cacheConfig.content.includes('DEFAULT_BLOB_THRESHOLD_BYTES = 65536'));
  assert.ok(cacheConfig.content.includes('DEFAULT_MAX_DISK_BYTES = 524288000'));
  assert.ok(cacheConfig.content.includes('DEFAULT_MAX_DISK_FILES = 10000'));
  assert.ok(cacheConfig.content.includes('DEFAULT_MAX_SINGLE_ENTRY_BYTES = 157286400'));
  assert.ok(cacheConfig.content.includes('DEFAULT_TOUCH_THROTTLE_SEC = 300'));
  assert.ok(cacheConfig.content.includes('PAPIHOST_STORAGE_DIR'));
  assert.ok(cacheConfig.content.includes('PAPIHOST_PUBLIC_DIR'));
  assert.ok(cacheConfig.content.includes('PAPIHOST_CONFIG_DIR'));

  assert.ok(safePath);
  assert.ok(safePath.content.includes('function sanitizeHost('));
  assert.ok(safePath.content.includes('function normalizeZipEntry('));
  assert.ok(safePath.content.includes('function normalizePublicUri('));
  assert.ok(safePath.content.includes('function shardedRelativePath('));

  assert.ok(domainRegistry);
  assert.ok(domainRegistry.content.includes('function resolveHost('));
  assert.ok(domainRegistry.content.includes('function rebuild('));
  assert.ok(domainRegistry.content.includes('opcache_invalidate('));
  assert.ok(domainRegistry.content.includes('rename('));

  assert.ok(publicCacheHtaccess);
  assert.ok(publicCacheHtaccess.content.includes('Options -ExecCGI'));
  assert.ok(publicCacheHtaccess.content.includes('RemoveHandler .php'));
  assert.ok(publicCacheHtaccess.content.includes('X-Content-Type-Options "nosniff"'));
  assert.equal(publicCacheHtaccess.content.includes('php_flag'), false);

  assert.ok(sprint1Test);
  assert.ok(sprint1Test.content.includes("PHP_SAPI !== 'cli'"));
});

test('generateConfigPhpContent and buildPhpSrcZip emit custom forms.email_aliases and forms.webhook_aliases safely', async () => {
  const php = generateConfigPhpContent({
    apiKey: 'pk_forms_test_1',
    hmacSecret: 'secret_forms_test_123456',
    contactTo: 'fallback@example.com',
    formEmailAliases: [
      { alias: 'sales', email: 'sales@acme.example' },
      { alias: 'support', email: '' },
      { alias: 'INVALID ALIAS!', email: 'bad@acme.example' },
    ],
    formWebhookAliases: [
      { alias: 'crm_leads', url: 'https://hooks.acme.example/leads', secret: "whsec_o'reilly" },
      { alias: 'insecure', url: 'http://hooks.acme.example/plain', secret: 'nope' },
    ],
  });

  assert.ok(php.includes("'sales' => 'sales@acme.example',"));
  assert.ok(
    php.includes(
      "'support' => getenv('CONTACT_TO_EMAIL') ?: (getenv('MAIL_TO') ?: 'fallback@example.com'),"
    )
  );
  assert.equal(php.includes('INVALID ALIAS'), false);
  assert.ok(php.includes("'crm_leads' => ["));
  assert.ok(php.includes("'url' => 'https://hooks.acme.example/leads',"));
  assert.ok(php.includes("'secret' => 'whsec_o\\'reilly',"));
  assert.equal(php.includes('insecure'), false);

  const zipBuf = await buildPhpSrcZip({
    apiKey: 'pk_forms_zip_1234',
    hmacSecret: 'abcdef0123456789abcdef0123456789',
    formEmailAliases: [{ alias: 'billing', email: 'billing@acme.example' }],
    formWebhookAliases: [
      { alias: 'slack_ops', url: 'https://hooks.slack.example/services/a/b/c', secret: 'whsec_123' },
    ],
  });
  const zip = await JSZip.loadAsync(zipBuf);
  const cfg = await zip.file('papihost-php/config/config.php')?.async('string');
  assert.ok(cfg);
  assert.ok(cfg.includes("'billing' => 'billing@acme.example',"));
  assert.ok(cfg.includes("'slack_ops' => ["));
  assert.ok(cfg.includes("'url' => 'https://hooks.slack.example/services/a/b/c',"));
});

test('PHP_MCP_TOOLS in mcpDocsData.ts achieves exact 181-tool parity with php-src/src/McpServer.php', () => {
  const mcpServerPhp = readPhpSrcFile('src/McpServer.php');
  assert.ok(mcpServerPhp);
  const validatorPhp = readPhpSrcFile('src/Core/BinaryUploadValidator.php');
  assert.ok(validatorPhp, 'Expected php-src/src/Core/BinaryUploadValidator.php to exist');
  assert.ok(validatorPhp.content.includes('EXECUTABLE_REJECTED'));
  assert.ok(validatorPhp.content.includes('ACTIVE_CONTENT_BLOCKED'));
  assert.ok(validatorPhp.content.includes('MIME_MISMATCH'));

  const frontControllerPhp = readPhpSrcFile('src/FrontController.php');
  assert.ok(frontControllerPhp);
  assert.ok(frontControllerPhp.content.includes("'/vfs/upload'"));
  assert.ok(frontControllerPhp.content.includes('WORKSPACE_UPLOAD_ROUTE_REGEX'));

  const actionGroupPaths = [
    'src/Actions/MariaDbActionGroup.php',
    'src/Actions/WorkspaceActionGroup.php',
    'src/Actions/DomainsActionGroup.php',
    'src/Actions/PluginsActionGroup.php',
    'src/Actions/HubActionGroup.php',
  ];
  const corePhpTools = Array.from(
    mcpServerPhp.content.matchAll(/\$this->toolDef\(\s*'([^']+)'/g),
    (m) => m[1]
  );
  const groupPhpTools: string[] = [];
  for (const groupPath of actionGroupPaths) {
    const groupFile = readPhpSrcFile(groupPath);
    assert.ok(groupFile, `Expected domain action group ${groupPath} to exist`);
    for (const m of groupFile.content.matchAll(/ToolSpec::def\(\s*'([^']+)'/g)) {
      groupPhpTools.push(m[1]);
    }
  }
  const phpToolNames = [...corePhpTools, ...groupPhpTools];
  const docToolNames = PHP_MCP_TOOLS.map((t) => t.name);

  assert.equal(phpToolNames.length, 181, `Expected 181 tools across McpServer.php + src/Actions/*ActionGroup.php, found ${phpToolNames.length}`);
  assert.equal(new Set(phpToolNames).size, 181, 'Duplicate MCP tool definitions detected across McpServer.php and ActionGroups');
  assert.equal(docToolNames.length, 181, `Expected 181 tools in PHP_MCP_TOOLS, found ${docToolNames.length}`);

  const docSet = new Set(docToolNames);
  const phpSet = new Set(phpToolNames);
  const missingInDocs = phpToolNames.filter((name) => !docSet.has(name));
  const extraInDocs = docToolNames.filter((name) => !phpSet.has(name));

  assert.deepEqual(missingInDocs, [], `Tools missing in mcpDocsData.ts: ${missingInDocs.join(', ')}`);
  assert.deepEqual(extraInDocs, [], `Extra tools in mcpDocsData.ts: ${extraInDocs.join(', ')}`);
  assert.ok(phpSet.has('papihost_workspace_vfs_write_batch'), 'Expected papihost_workspace_vfs_write_batch in PHP MCP tools');
  assert.ok(phpSet.has('papihost_workspace_vfs_presign_upload'), 'Expected papihost_workspace_vfs_presign_upload in PHP MCP tools');
  assert.ok(phpSet.has('papihost_workspace_vfs_changes'), 'Expected papihost_workspace_vfs_changes in PHP MCP tools');
  assert.ok(phpSet.has('papihost_workspace_vfs_stat_batch'), 'Expected papihost_workspace_vfs_stat_batch in PHP MCP tools');
  assert.ok(phpSet.has('papihost_workspace_vfs_presign_download_batch'), 'Expected papihost_workspace_vfs_presign_download_batch in PHP MCP tools');
  assert.ok(phpSet.has('papihost_workspace_vfs_presign_upload_batch'), 'Expected papihost_workspace_vfs_presign_upload_batch in PHP MCP tools');
  assert.ok(phpSet.has('papihost_workspace_vfs_copy'), 'Expected papihost_workspace_vfs_copy in PHP MCP tools');
  assert.ok(phpSet.has('papihost_workspace_share_create'), 'Expected papihost_workspace_share_create in PHP MCP tools');
  assert.ok(phpSet.has('papihost_workspace_share_list'), 'Expected papihost_workspace_share_list in PHP MCP tools');
  assert.ok(phpSet.has('papihost_workspace_share_revoke'), 'Expected papihost_workspace_share_revoke in PHP MCP tools');
  assert.ok(phpSet.has('papihost_workspace_schedule_replay'), 'Expected papihost_workspace_schedule_replay in PHP MCP tools');
  assert.ok(phpSet.has('papihost_agent_upgrade'), 'Expected papihost_agent_upgrade in PHP MCP tools');
  assert.ok(phpSet.has('papihost_agent_rollback'), 'Expected papihost_agent_rollback in PHP MCP tools');
  assert.ok(phpSet.has('papihost_kb_review_batch'), 'Expected papihost_kb_review_batch in PHP MCP tools');
  assert.equal(
    PHP_MCP_TOOLS.filter((t) => t.category === 'domains').length,
    16,
    'Expected 16 documented Multi-Domain Hosting tools'
  );
  assert.equal(
    PHP_MCP_TOOLS.filter((t) => t.category === 'plugins').length,
    19,
    'Expected 19 documented Plugin Ecosystem tools'
  );
  assert.equal(
    PHP_MCP_TOOLS.filter((t) => t.category === 'hub').length,
    40,
    'Expected 40 documented Shared Agent Hub tools'
  );

  const wsPhp = readPhpSrcFile('src/WorkspaceManager.php');
  const appPhp = readPhpSrcFile('src/Application.php');
  const wsGroupPhp = readPhpSrcFile('src/Actions/WorkspaceActionGroup.php');
  const hubGroupPhp = readPhpSrcFile('src/Actions/HubActionGroup.php');
  const deployerPhp = readPhpSrcFile('src/Deployer.php');
  const memberPhp = readPhpSrcFile('src/MemberManager.php');
  const schedulePhp = readPhpSrcFile('src/ScheduleManager.php');
  assert.ok(wsPhp && wsPhp.content.includes('function writeVfsFilesBatch('), 'WorkspaceManager.php must implement writeVfsFilesBatch');
  assert.ok(wsPhp.content.includes('function upsertVfsMetaBatch('), 'WorkspaceManager.php must batch sidecar metadata updates');
  assert.ok(appPhp && appPhp.content.includes('Actions\\ActionRegistry'), 'Application.php must delegate domain actions to Actions\\ActionRegistry');
  assert.ok(wsGroupPhp && wsGroupPhp.content.includes("'workspace.vfs.write_batch'"), 'WorkspaceActionGroup.php must route workspace.vfs.write_batch');
  assert.ok(wsGroupPhp.content.includes("'workspace.schedule.replay'"), 'WorkspaceActionGroup.php must route workspace.schedule.replay');
  assert.ok(appPhp.content.includes("'agent.rollback'"), 'Application.php must route agent.rollback');
  assert.ok(hubGroupPhp && hubGroupPhp.content.includes("'hub.kb.review_batch'"), 'HubActionGroup.php must route hub.kb.review_batch');
  assert.ok(schedulePhp && schedulePhp.content.includes('function ensureSchemaMigrations('), 'ScheduleManager.php must migrate existing SQLite schedules table');
  assert.ok(schedulePhp.content.includes('idempotency_key'), 'ScheduleManager.php must support idempotency_key deduplication');
  assert.ok(schedulePhp.content.includes('dead_letter'), 'ScheduleManager.php must track dead_letter failure status');
  assert.ok(schedulePhp.content.includes('function replaySchedule('), 'ScheduleManager.php must implement replaySchedule');
  assert.ok(deployerPhp && deployerPhp.content.includes('TOKEN_PARSE'), 'Deployer.php must validate PHP syntax via TOKEN_PARSE before self-upgrade');
  assert.ok(deployerPhp.content.includes('function rollbackAgent('), 'Deployer.php must implement rollbackAgent');
  assert.ok(mcpServerPhp.content.includes('function canUpgradeAgent('), 'McpServer.php must gate agent self-upgrade tools via canUpgradeAgent');
  assert.ok(memberPhp && memberPhp.content.includes('allow_agent_upgrade'), 'MemberManager.php must enforce admin-only allow_agent_upgrade policy');

  const hubPhp = readPhpSrcFile('src/AgentHubManager.php');
  assert.ok(hubPhp, 'src/AgentHubManager.php must exist');
  assert.ok(hubPhp.content.includes('declare(strict_types=1);'), 'AgentHubManager.php must declare strict_types');
  assert.ok(hubPhp.content.includes('function reviewStandardsBatch('), 'AgentHubManager.php must implement reviewStandardsBatch');
  const upgradePaths = new Set(buildAgentUpgradeFiles().map((f) => f.path));
  assert.ok(upgradePaths.has('src/AgentHubManager.php'), 'AgentHubManager.php must be packaged in agent upgrades');
  assert.ok(upgradePaths.has('src/ScheduleManager.php'), 'ScheduleManager.php must be packaged in agent upgrades');
});

test('PHP Core framework primitives and front-site strategies are strict-typed, packaged in upgrades, and wired cleanly', () => {
  const coreFiles = [
    'src/Core/AgentConfig.php',
    'src/Core/AtomicFileStore.php',
    'src/Core/HardenedHttpClient.php',
    'src/Core/HttpHeaders.php',
    'src/Core/ServiceContainer.php',
    'src/Core/SqlGuard.php',
    'src/Core/SqliteConnectionFactory.php',
  ];

  const upgradePaths = new Set(buildAgentUpgradeFiles().map((f) => f.path));

  for (const rel of coreFiles) {
    const file = readPhpSrcFile(rel);
    assert.ok(file, `Expected Core framework file missing: ${rel}`);
    assert.ok(file.content.includes('declare(strict_types=1);'), `${rel} must declare strict_types=1`);
    assert.ok(file.content.includes('namespace PapiHost\\Core;'), `${rel} must use PapiHost\\Core namespace`);
    assert.equal(file.content.includes('readonly class'), false, `${rel} must stay PHP 8.1 compatible (no PHP 8.2 readonly class)`);
    assert.equal(isAllowedAgentRuntimePath(rel), true, `${rel} must be allowed in agent runtime path filter`);
    assert.ok(upgradePaths.has(rel), `${rel} must be included in agent upgrade payload`);
  }

  for (const sqlConsumer of ['src/DatabaseManager.php', 'src/MariaDbManager.php', 'src/WorkspaceManager.php']) {
    const src = readPhpSrcFile(sqlConsumer);
    assert.ok(src && src.content.includes('SqlGuard::inspect('), `${sqlConsumer} must classify SQL via SqlGuard::inspect()`);
  }

  const handlerInterface = readPhpSrcFile('src/Domains/FrontSiteHandlerInterface.php');
  const staticHandler = readPhpSrcFile('src/Domains/StaticSiteHandler.php');
  const singleHtml = readPhpSrcFile('src/Domains/SingleHtmlHandler.php');
  const zipSite = readPhpSrcFile('src/Domains/ZipSiteHandler.php');
  const reverseProxy = readPhpSrcFile('src/Domains/ReverseProxyHandler.php');
  const app = readPhpSrcFile('src/Application.php');
  const fc = readPhpSrcFile('src/FrontController.php');

  assert.ok(handlerInterface && handlerInterface.content.includes('interface FrontSiteHandlerInterface'));
  assert.ok(staticHandler && staticHandler.content.includes('implements FrontSiteHandlerInterface'));
  assert.ok(singleHtml && singleHtml.content.includes('implements FrontSiteHandlerInterface'));
  assert.ok(zipSite && zipSite.content.includes('implements FrontSiteHandlerInterface'));
  assert.ok(reverseProxy && reverseProxy.content.includes('implements FrontSiteHandlerInterface'));
  assert.ok(upgradePaths.has('src/Domains/FrontSiteHandlerInterface.php'));
  assert.ok(upgradePaths.has('src/Domains/StaticSiteHandler.php'));

  // Application kernel uses lazy ServiceContainer + ActionRegistry; WorkspaceActionGroup owns withActiveMember
  const wsGroup = readPhpSrcFile('src/Actions/WorkspaceActionGroup.php');
  assert.ok(app && app.content.includes('new Core\\ServiceContainer($security, $config)'));
  assert.ok(app.content.includes('new Actions\\ActionRegistry()'));
  assert.ok(wsGroup && wsGroup.content.includes('private function withActiveMember('));

  // FrontController delegates static sites to StaticSiteHandler & management check to AgentConfig
  assert.ok(fc && fc.content.includes('StaticSiteHandler::resolveFile('));
  assert.ok(fc.content.includes('new StaticSiteHandler($config, $cacheConfig)'));
  assert.ok(fc.content.includes('AgentConfig::isManagementHost($config, $server)'));
});

test('PHP ZIP Plugin engine classes are strict-typed, packaged in upgrades & ZIP, and wired into config/FrontController/McpServer', async () => {
  const pluginFiles = [
    'src/Plugins/PluginAutoloader.php',
    'src/Plugins/PluginManifestValidator.php',
    'src/Plugins/PluginSecurityScanner.php',
    'src/Plugins/PluginSignatureVerifier.php',
    'src/Plugins/PluginRegistryService.php',
    'src/Plugins/PluginStore.php',
    'src/Plugins/PluginContext.php',
    'src/Plugins/PluginArchiveService.php',
    'src/Plugins/PluginRuntime.php',
    'src/Plugins/PluginManager.php',
  ];

  const upgradePaths = new Set(buildAgentUpgradeFiles().map((f) => f.path));
  for (const rel of pluginFiles) {
    const file = readPhpSrcFile(rel);
    assert.ok(file, `Expected Plugin class missing: ${rel}`);
    assert.ok(file.content.includes('declare(strict_types=1);'), `${rel} must declare strict_types=1`);
    assert.ok(file.content.includes('namespace PapiHost\\Plugins;'), `${rel} must use PapiHost\\Plugins namespace`);
    assert.equal(file.content.includes('readonly class'), false, `${rel} must remain PHP 8.1 compatible`);
    assert.equal(isAllowedAgentRuntimePath(rel), true, `${rel} must be allowed in agent runtime path filter`);
    assert.ok(upgradePaths.has(rel), `${rel} must be packaged in agent upgrades`);
  }

  const signCli = readPhpSrcFile('bin/plugin_sign.php');
  assert.ok(signCli && signCli.content.includes("PHP_SAPI !== 'cli'"));
  assert.ok(upgradePaths.has('bin/plugin_sign.php'));

  assert.equal(upgradePaths.has('tests/plugins_test.php'), false);
  const pluginsTest = readPhpSrcFile('tests/plugins_test.php');
  assert.ok(pluginsTest && pluginsTest.content.includes("PHP_SAPI !== 'cli'"));

  const cfgPhp = generateConfigPhpContent({
    apiKey: 'pk_plug_123456',
    hmacSecret: 'secret_plug_1234567890abcdef',
  });
  assert.ok(cfgPhp.includes("'plugins' => ["));
  assert.ok(cfgPhp.includes("'safe_mode' => false,"));
  assert.ok(cfgPhp.includes("'block_high_risk_php' => true,"));
  assert.ok(cfgPhp.includes("'signing' => ["));
  assert.ok(cfgPhp.includes("'git_credentials' => ["));
  assert.ok(cfgPhp.includes("'registries' => [],"));
  assert.ok(cfgPhp.includes("'api.github.com',"));

  const zipBuf = await buildPhpSrcZip();
  const zip = await JSZip.loadAsync(zipBuf);
  const entryNames = Object.keys(zip.files);
  assert.ok(entryNames.includes('papihost-php/storage/plugins/'));
  assert.ok(entryNames.includes('papihost-php/src/Plugins/PluginAutoloader.php'));
  assert.ok(entryNames.includes('papihost-php/src/Plugins/PluginManager.php'));
  assert.ok(entryNames.includes('papihost-php/src/Plugins/PluginRuntime.php'));
  assert.ok(entryNames.includes('papihost-php/src/Plugins/PluginSignatureVerifier.php'));
  assert.ok(entryNames.includes('papihost-php/src/Plugins/PluginRegistryService.php'));
  assert.ok(entryNames.includes('papihost-php/bin/plugin_sign.php'));

  const fc = readPhpSrcFile('src/FrontController.php');
  const mcp = readPhpSrcFile('src/McpServer.php');
  assert.ok(fc && fc.content.includes('tryHandlePluginRoute('));
  assert.ok(fc.content.includes('applyFrontSitePluginFilters('));
  assert.ok(fc.content.includes('resolvePluginRuntime('));
  assert.ok(fc.content.includes('runFrontSiteAfterRender('));
  assert.ok(mcp && mcp.content.includes('papihost://plugins'));
  assert.ok(mcp && mcp.content.includes('manage-plugin-lifecycle'));
  assert.ok(mcp && mcp.content.includes("str_starts_with($toolName, 'plugin_')"));
});

test('PHP static method cross-reference integrity, PHP 8.1 strictness, and static-only private constructors hold across all php-src classes', () => {
  interface PhpClassInfo {
    fqcn: string;
    relPath: string;
    kind: 'class' | 'interface' | 'trait' | 'enum';
    extendsFqcn: string | null;
    staticMethods: Set<string>;
    instanceMethods: Set<string>;
    hasPrivateConstruct: boolean;
  }

  const allFiles = listPhpSrcFiles().filter(
    (f) => f.path.endsWith('.php') && (f.path.startsWith('src/') || f.path.startsWith('bin/'))
  );
  const srcFiles = allFiles.filter((f) => f.path.startsWith('src/'));
  assert.ok(srcFiles.length >= 60, `Expected at least 60 PHP src classes, found ${srcFiles.length}`);

  const classMap = new Map<string, PhpClassInfo>();
  const fileImports = new Map<string, { ns: string; aliases: Map<string, string>; stripped: string }>();

  const resolveClassRef = (ref: string, ns: string, aliases: Map<string, string>): string => {
    const clean = ref.trim();
    if (clean.startsWith('\\')) {
      return clean.slice(1);
    }
    const parts = clean.split('\\');
    const first = parts[0];
    if (aliases.has(first)) {
      const base = aliases.get(first)!;
      return parts.length === 1 ? base : `${base}\\${parts.slice(1).join('\\')}`;
    }
    return ns ? `${ns}\\${clean}` : clean;
  };

  // Pass 1: parse namespaces, imports, class declarations, and declared methods
  for (const entry of allFiles) {
    const file = readPhpSrcFile(entry.path);
    assert.ok(file, `Could not read ${entry.path}`);

    if (entry.path.startsWith('src/')) {
      assert.ok(
        file.content.includes('declare(strict_types=1);'),
        `${entry.path} must declare strict_types=1`
      );
      assert.equal(
        /\breadonly\s+class\b/.test(file.content),
        false,
        `${entry.path} must not use PHP 8.2 readonly class syntax`
      );
    }

    const stripped = stripPhpCommentsAndStrings(file.content);
    const nsMatch = stripped.match(/\bnamespace\s+([A-Za-z_][A-Za-z0-9_\\]*)\s*;/);
    const ns = nsMatch ? nsMatch[1] : '';

    const aliases = new Map<string, string>();
    for (const m of stripped.matchAll(/^\s*use\s+(?!function\b|const\b)([A-Za-z_\\][A-Za-z0-9_\\]*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?\s*;/gm)) {
      const fqcn = m[1].replace(/^\\/, '');
      const alias = m[2] || fqcn.split('\\').pop()!;
      aliases.set(alias, fqcn);
    }
    fileImports.set(entry.path, { ns, aliases, stripped });

    const classDecl = stripped.match(
      /\b(?:final\s+|abstract\s+)?(class|interface|trait|enum)\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+extends\s+([A-Za-z_\\][A-Za-z0-9_\\]*))?/
    );
    if (!classDecl) continue;

    const kind = classDecl[1] as PhpClassInfo['kind'];
    const shortName = classDecl[2];
    const fqcn = ns ? `${ns}\\${shortName}` : shortName;
    const extendsFqcn = classDecl[3] ? resolveClassRef(classDecl[3], ns, aliases) : null;

    const staticMethods = new Set<string>();
    const instanceMethods = new Set<string>();
    let hasPrivateConstruct = false;

    const methodRegex =
      /\b((?:(?:public|protected|private|final|abstract|static)\s+)*)function\s+&?\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
    for (const mm of stripped.matchAll(methodRegex)) {
      const mods = mm[1] || '';
      const methodName = mm[2];
      // Skip closures / anonymous functions (`static function (` has no name; named top-level helpers in bootstrap/bin have no visibility)
      if (!/\b(?:public|protected|private)\b/.test(mods)) continue;
      if (methodName === '__construct') {
        if (/\bprivate\b/.test(mods)) hasPrivateConstruct = true;
        continue;
      }
      if (/\bstatic\b/.test(mods)) {
        staticMethods.add(methodName);
      } else {
        instanceMethods.add(methodName);
      }
    }

    classMap.set(fqcn, {
      fqcn,
      relPath: entry.path,
      kind,
      extendsFqcn,
      staticMethods,
      instanceMethods,
      hasPrivateConstruct,
    });
  }

  // Helper: check static method existence walking parent chain
  const hasStaticMethod = (fqcn: string, methodName: string): boolean => {
    let cur: string | null = fqcn;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const info = classMap.get(cur);
      if (!info) return false;
      if (info.staticMethods.has(methodName)) return true;
      cur = info.extendsFqcn;
    }
    return false;
  };

  // Pass 2: verify EVERY static method call targeting a PapiHost\* class resolves cleanly
  const brokenCalls: string[] = [];
  for (const entry of allFiles) {
    const meta = fileImports.get(entry.path)!;
    const ownClass = Array.from(classMap.values()).find((c) => c.relPath === entry.path);
    const callRegex = /([A-Za-z_\\][A-Za-z0-9_\\]*)::([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
    for (const m of meta.stripped.matchAll(callRegex)) {
      const rawClass = m[1];
      const methodName = m[2];
      if (rawClass === 'parent') continue;

      let targetFqcn: string;
      if (rawClass === 'self' || rawClass === 'static') {
        if (!ownClass) continue;
        targetFqcn = ownClass.fqcn;
      } else {
        targetFqcn = resolveClassRef(rawClass, meta.ns, meta.aliases);
      }

      if (!classMap.has(targetFqcn)) {
        // Built-in PHP classes (PDO, ZipArchive, Closure, etc.) are not in classMap
        continue;
      }

      if (!hasStaticMethod(targetFqcn, methodName)) {
        brokenCalls.push(`${entry.path}: ${rawClass}::${methodName}() -> ${targetFqcn} has no static method ${methodName}`);
      }
    }
  }
  assert.deepEqual(brokenCalls, [], `Broken PHP static method calls detected:\n${brokenCalls.join('\n')}`);

  // Pass 2b: verify every `use PapiHost\*` import resolves to an existing PHP class/interface/trait/enum
  const brokenImports: string[] = [];
  for (const entry of allFiles) {
    const meta = fileImports.get(entry.path)!;
    for (const [, fqcn] of meta.aliases) {
      if (fqcn.startsWith('PapiHost\\') && !classMap.has(fqcn)) {
        brokenImports.push(`${entry.path}: use ${fqcn}; (not found in php-src/src)`);
      }
    }
  }
  assert.deepEqual(brokenImports, [], `Broken PapiHost\\* use imports detected:\n${brokenImports.join('\n')}`);

  // Pass 3: verify every static-only concrete class declares private function __construct()
  const instantiableStaticOnly: string[] = [];
  for (const info of classMap.values()) {
    if (info.kind !== 'class' || info.extendsFqcn !== null) continue;
    if (info.staticMethods.size > 0 && info.instanceMethods.size === 0 && !info.hasPrivateConstruct) {
      instantiableStaticOnly.push(`${info.relPath} (${info.fqcn})`);
    }
  }
  assert.deepEqual(
    instantiableStaticOnly,
    [],
    `Static-only classes missing private function __construct(): ${instantiableStaticOnly.join(', ')}`
  );

  // Pass 4: verify canonical Core\* adoption and regression guards
  const pluginCtx = readPhpSrcFile('src/Plugins/PluginContext.php')!;
  const pluginStore = readPhpSrcFile('src/Plugins/PluginStore.php')!;
  const hubMgr = readPhpSrcFile('src/AgentHubManager.php')!;
  const proxyGuard = readPhpSrcFile('src/Domains/ProxySecurityGuard.php')!;
  const domainMgr = readPhpSrcFile('src/Domains/DomainManager.php')!;
  assert.ok(pluginCtx.content.includes('use PapiHost\\Cache\\DomainRegistry;'));
  assert.ok(pluginCtx.content.includes('new DomainRegistry(CacheConfig::fromArray($this->config))'));
  assert.ok(pluginCtx.content.includes('->resolveHost($safeHost)'));
  assert.ok(pluginCtx.content.includes('CacheConfig::fromArray('));
  assert.ok(pluginCtx.content.includes('SqliteConnectionFactory::open('));
  assert.ok(pluginCtx.content.includes('HardenedHttpClient::send('));
  assert.ok(pluginStore.content.includes('SqliteConnectionFactory::ensureColumns('));
  assert.ok(pluginStore.content.includes('SafePath::sanitizeHost('));
  assert.ok(hubMgr.content.includes('AtomicFileStore::writeAtomic('));
  assert.equal(hubMgr.content.includes('AtomicFileStore::write('), false);
  assert.ok(proxyGuard.content.includes('function resolveAndValidatePublicIps('));
  assert.ok(domainMgr.content.includes("'domain.published'"));
});

test('PHP modular Actions\\ActionRegistry and domain ActionGroupInterface modules enforce strict typing, zero duplicates, RBAC/write-action parity, and upgrade packaging', async () => {
  const actionFiles = [
    'src/Actions/ActionGroupInterface.php',
    'src/Actions/ToolSpec.php',
    'src/Actions/ActionRegistry.php',
    'src/Actions/DomainsActionGroup.php',
    'src/Actions/PluginsActionGroup.php',
    'src/Actions/HubActionGroup.php',
    'src/Actions/MariaDbActionGroup.php',
    'src/Actions/WorkspaceActionGroup.php',
  ];

  const upgradePaths = new Set(buildAgentUpgradeFiles().map((f) => f.path));
  const zipBuf = await buildPhpSrcZip();
  const zip = await JSZip.loadAsync(zipBuf);
  const zipEntries = new Set(Object.keys(zip.files));

  for (const rel of actionFiles) {
    const file = readPhpSrcFile(rel);
    assert.ok(file, `Expected Actions module missing: ${rel}`);
    assert.ok(file.content.includes('declare(strict_types=1);'), `${rel} must declare strict_types=1`);
    assert.ok(file.content.includes('namespace PapiHost\\Actions;'), `${rel} must use PapiHost\\Actions namespace`);
    assert.equal(file.content.includes('readonly class'), false, `${rel} must stay PHP 8.1 compatible`);
    assert.equal(isAllowedAgentRuntimePath(rel), true, `${rel} must be allowed in agent runtime path filter`);
    assert.ok(upgradePaths.has(rel), `${rel} must be packaged in buildAgentUpgradeFiles()`);
    assert.ok(zipEntries.has(`papihost-php/${rel}`), `${rel} must be packaged in buildPhpSrcZip()`);
  }

  // Helper to extract string literal arrays from PHP method bodies or class constants
  const extractStringArray = (content: string, anchorRegex: RegExp): string[] => {
    const m = content.match(anchorRegex);
    assert.ok(m, `Could not locate array matching ${anchorRegex}`);
    return Array.from(m[1].matchAll(/'([^']+)'/g), (item) => item[1]);
  };

  const mcpPhp = readPhpSrcFile('src/McpServer.php')!;
  const appPhp = readPhpSrcFile('src/Application.php')!;
  assert.ok(mcpPhp.content.includes('Actions\\ActionRegistry'));
  assert.ok(mcpPhp.content.includes('modular_action_registry'));
  assert.ok(appPhp.content.includes('$this->actionRegistry()->dispatchRest('));

  const coreWriteActions = extractStringArray(mcpPhp.content, /private const CORE_WRITE_ACTIONS = \[([\s\S]*?)\];/);
  const coreRootAdmin = extractStringArray(mcpPhp.content, /private const CORE_ROOT_ADMIN_ONLY_TOOLS = \[([\s\S]*?)\];/);
  const coreMemberAllowed = extractStringArray(mcpPhp.content, /private const CORE_MEMBER_ALLOWED_TOOLS = \[([\s\S]*?)\];/);

  const groupFiles = [
    'src/Actions/DomainsActionGroup.php',
    'src/Actions/PluginsActionGroup.php',
    'src/Actions/HubActionGroup.php',
    'src/Actions/MariaDbActionGroup.php',
    'src/Actions/WorkspaceActionGroup.php',
  ];

  const allWriteActions = [...coreWriteActions];
  const allRootAdmin = [...coreRootAdmin];
  const allMemberAllowed = [...coreMemberAllowed];
  const allRestActions: string[] = [];

  // Extract core REST actions from Application.php match ($action)
  const appMatchBlock = appPhp.content.match(/return match \(\$action\) \{([\s\S]*?)default =>/);
  assert.ok(appMatchBlock, 'Expected match ($action) block in Application.php');
  for (const m of appMatchBlock[1].matchAll(/^ {12}'([a-z0-9._-]+)'\s*=>/gm)) {
    allRestActions.push(m[1]);
  }

  for (const rel of groupFiles) {
    const src = readPhpSrcFile(rel)!.content;
    assert.ok(src.includes('implements ActionGroupInterface'), `${rel} must implement ActionGroupInterface`);

    const groupWrites = extractStringArray(src, /function writeActions\(\): array\s*\{\s*return \[([\s\S]*?)\];/);
    const groupRootAdmin = extractStringArray(src, /function rootAdminOnlyTools\(\): array\s*\{\s*return \[([\s\S]*?)\];/);
    const groupMemberAllowed = extractStringArray(src, /function memberAllowedTools\(\): array\s*\{\s*return \[([\s\S]*?)\];/);

    allWriteActions.push(...groupWrites);
    allRootAdmin.push(...groupRootAdmin);
    allMemberAllowed.push(...groupMemberAllowed);

    // Every ToolSpec::def() in the group must also be mapped in that group's mapMcpTool()
    const specs = Array.from(src.matchAll(/ToolSpec::def\(\s*'([^']+)'/g), (m) => m[1]);
    const mapBlock = src.match(/function mapMcpTool\([\s\S]*?return match \(\$toolName\) \{([\s\S]*?)default => null,/);
    assert.ok(mapBlock, `Expected mapMcpTool match block in ${rel}`);
    const mappedTools = new Set(Array.from(mapBlock[1].matchAll(/'(papihost_[a-z0-9_]+)'\s*=>/g), (m) => m[1]));
    for (const specName of specs) {
      assert.ok(mappedTools.has(specName), `${rel}: ToolSpec::def('${specName}') is missing from mapMcpTool()`);
    }

    const restBlock = src.match(/function dispatchRest\([\s\S]*?return match \(\$action\) \{([\s\S]*?)default => null,/);
    assert.ok(restBlock, `Expected dispatchRest match block in ${rel}`);
    for (const m of restBlock[1].matchAll(/^ {12}'([a-z0-9._-]+)'\s*=>/gm)) {
      allRestActions.push(m[1]);
    }
  }

  // Zero duplicate REST actions across Application + all 5 ActionGroups
  assert.equal(
    new Set(allRestActions).size,
    allRestActions.length,
    'Duplicate REST action routes detected across Application.php and ActionGroups'
  );
  assert.ok(allRestActions.length >= 150, `Expected >= 150 total REST actions, found ${allRestActions.length}`);

  // Exact RBAC and write-action parity with v1.8.1 ActionGroups
  assert.equal(allWriteActions.length, 83, `Expected 83 total write actions, found ${allWriteActions.length}`);
  assert.equal(new Set(allWriteActions).size, 83, 'Duplicate write actions detected');
  assert.equal(allRootAdmin.length, 55, `Expected 55 total root_admin-only tools, found ${allRootAdmin.length}`);
  assert.equal(new Set(allRootAdmin).size, 55, 'Duplicate root_admin-only tools detected');
  assert.equal(allMemberAllowed.length, 86, `Expected 86 total member-allowed tools, found ${allMemberAllowed.length}`);
  assert.equal(new Set(allMemberAllowed).size, 86, 'Duplicate member-allowed tools detected');

  // Strict security invariant: no tool can ever be both root_admin-only and member-allowed
  const rootSet = new Set(allRootAdmin);
  const overlap = allMemberAllowed.filter((t) => rootSet.has(t));
  assert.deepEqual(overlap, [], `Privilege escalation overlap between root_admin and member tool sets: ${overlap.join(', ')}`);

  // Spot-check critical security-gated entries across domains
  for (const requiredRootTool of [
    'papihost_grant_member_admin',
    'papihost_domains_upsert',
    'papihost_plugins_install',
    'papihost_mariadb_query',
    'papihost_hub_storage_configure',
  ]) {
    assert.ok(rootSet.has(requiredRootTool), `Expected ${requiredRootTool} to remain root_admin-only`);
  }
  const writeSet = new Set(allWriteActions);
  for (const requiredWriteAction of [
    'files.write',
    'domains.upsert',
    'plugins.install',
    'db.mariadb.upsert',
    'workspace.vfs.write_batch',
    'workspace.vfs.copy',
    'workspace.share.create',
    'workspace.share.revoke',
    'hub.kb.review_batch',
  ]) {
    assert.ok(writeSet.has(requiredWriteAction), `Expected ${requiredWriteAction} to remain write-guarded`);
  }
});

test('PHP v1.6.1 strict validation, deterministic tools_schema_hash, workspace upload limits, and optional member_id maintain 100% parity with Next.js', () => {
  const toolSpec = readPhpSrcFile('src/Actions/ToolSpec.php')!;
  const mcpProtocol = readPhpSrcFile('src/McpProtocol.php')!;
  const pluginMgr = readPhpSrcFile('src/Plugins/PluginManager.php')!;
  const mcpServer = readPhpSrcFile('src/McpServer.php')!;
  const binaryValidator = readPhpSrcFile('src/Core/BinaryUploadValidator.php')!;
  const workspaceMgr = readPhpSrcFile('src/WorkspaceManager.php')!;
  const wsGroup = readPhpSrcFile('src/Actions/WorkspaceActionGroup.php')!;
  const v161Test = readPhpSrcFile('tests/v161_parity_test.php');

  // 1. ToolSpec emits additionalProperties: false by default
  assert.ok(toolSpec.content.includes('bool $additionalProperties = false'));
  assert.ok(toolSpec.content.includes("'additionalProperties' => \$additionalProperties"));

  // 2. McpProtocol implements strict argument validation and canonical tools_schema_hash
  assert.ok(mcpProtocol.content.includes('public static function validateToolArguments('));
  assert.ok(mcpProtocol.content.includes('public static function computeToolsSchemaHash('));
  assert.ok(mcpProtocol.content.includes("'papihost_plugins_validate'"));
  assert.ok(mcpProtocol.content.includes("Use \"php_code\" instead of \"code\""));

  // 3. PluginManager::validateManifest enforces defense-in-depth unknown key checks
  assert.ok(pluginMgr.content.includes("['manifest', 'manifest_json', 'php_code']"));

  // 4. McpServer validates raw args with -32602, exposes tools_count & tools_schema_hash,
  //    handles papihost://health + papihost://quotas, and enforces tier-aware member_id requirements
  assert.ok(mcpServer.content.includes('McpProtocol::validateToolArguments('));
  assert.ok(mcpServer.content.includes('-32602'));
  assert.ok(mcpServer.content.includes('McpProtocol::computeToolsSchemaHash('));
  assert.ok(mcpServer.content.includes("'tools_count'"));
  assert.ok(mcpServer.content.includes("'tools_schema_hash'"));
  assert.ok(mcpServer.content.includes("'strict_arg_validation' => true"));
  assert.ok(mcpServer.content.includes("$uri === 'papihost://health'"));
  assert.ok(mcpServer.content.includes("$uri === 'papihost://quotas'"));
  assert.ok(mcpServer.content.includes('private function applyTierSchemaRequirements('));

  // 5. BinaryUploadValidator::disallowedExtensions() exact 46-extension parity with Next.js
  assert.ok(binaryValidator.content.includes('public static function disallowedExtensions(): array'));
  const execBlock = binaryValidator.content.match(/private const BLOCKED_EXECUTABLE_EXTENSIONS = \[([\s\S]*?)\];/);
  const webBlock = binaryValidator.content.match(/private const ACTIVE_WEB_EXTENSIONS = \[([\s\S]*?)\];/);
  assert.ok(execBlock && webBlock, 'Expected extension tables in BinaryUploadValidator.php');
  const phpDisallowed = new Set<string>();
  for (const m of execBlock[1].matchAll(/'([a-z0-9]+)'\s*=>\s*(true|false)/g)) {
    if (m[2] === 'true') phpDisallowed.add(m[1]);
  }
  for (const m of webBlock[1].matchAll(/'([a-z0-9]+)'\s*=>\s*(true|false)/g)) {
    if (m[2] === 'true') phpDisallowed.add(m[1]);
  }
  const phpSorted = Array.from(phpDisallowed).sort();
  assert.deepEqual(
    phpSorted,
    [...WORKSPACE_DISALLOWED_UPLOAD_EXTENSIONS],
    'PHP BinaryUploadValidator::disallowedExtensions() must match Next.js WORKSPACE_DISALLOWED_UPLOAD_EXTENSIONS exactly'
  );

  // 6. WorkspaceManager populates all 6 upload limit & quota fields cleanly
  assert.ok(workspaceMgr.content.includes('public function getUploadLimits('));
  assert.ok(workspaceMgr.content.includes('private function countActiveVfsEntries('));
  for (const key of [
    'max_single_file_bytes',
    'workspace_quota_bytes',
    'used_bytes',
    'free_bytes',
    'active_file_count',
    'disallowed_extensions',
    'upload_limits',
  ]) {
    assert.ok(
      workspaceMgr.content.includes(`'${key}'`),
      `WorkspaceManager.php must populate '${key}'`
    );
  }

  // 7. WorkspaceActionGroup marks member_id optional across all 44 tool specs and validates in withActiveMember()
  const wsSpecsSection = wsGroup.content.match(/function mcpToolSpecs\(\): array[\s\S]*?return \[([\s\S]*?)\n        \];/);
  assert.ok(wsSpecsSection, 'Expected mcpToolSpecs() in WorkspaceActionGroup.php');
  const wsChunks = wsSpecsSection[1].split('ToolSpec::def(').slice(1);
  assert.equal(wsChunks.length, 44, `Expected 44 workspace ToolSpec::def() calls, found ${wsChunks.length}`);
  for (const chunk of wsChunks) {
    const nameMatch = chunk.match(/^\s*'(papihost_workspace_[a-z0-9_]+)'/);
    assert.ok(nameMatch, `Unexpected workspace ToolSpec chunk: ${chunk.slice(0, 60)}`);
    const toolName = nameMatch[1];
    // Look at the optional 4th argument ($required array) after the properties closing bracket
    const reqMatch = chunk.match(/\n\s{16}\],\s*\n?\s*\[([^\]]*)\]\s*\)/);
    if (reqMatch) {
      assert.equal(
        reqMatch[1].includes("'member_id'"),
        false,
        `WorkspaceActionGroup ToolSpec for ${toolName} must keep member_id optional (tier-enforced by McpServer)`
      );
    }
  }
  assert.ok(
    wsGroup.content.includes('Missing required "member_id" argument'),
    'WorkspaceActionGroup::withActiveMember() must throw clear error when member_id is empty'
  );

  // 8. Native PHP 8.1+ CLI parity test exists, is strict-typed, CLI-guarded, and excluded from agent upgrades
  assert.ok(v161Test, 'Expected php-src/tests/v161_parity_test.php to exist');
  assert.ok(v161Test.content.includes('declare(strict_types=1);'));
  assert.ok(v161Test.content.includes("PHP_SAPI !== 'cli'"));
  const upgradePaths = new Set(buildAgentUpgradeFiles().map((f) => f.path));
  assert.equal(upgradePaths.has('tests/v161_parity_test.php'), false);
});

test('PHP v1.7.0 implements incremental VFS sync, batch stat/presign, server-side copy, safe inline previews, and revocable shares', async () => {
  const shareMgr = readPhpSrcFile('src/WorkspaceShareManager.php');
  const wsMgr = readPhpSrcFile('src/WorkspaceManager.php');
  const responder = readPhpSrcFile('src/Cache/HttpFileResponder.php');
  const fc = readPhpSrcFile('src/FrontController.php');
  const mcpProto = readPhpSrcFile('src/McpProtocol.php');
  const mcpSrv = readPhpSrcFile('src/McpServer.php');
  const wsGroup = readPhpSrcFile('src/Actions/WorkspaceActionGroup.php');
  const container = readPhpSrcFile('src/Core/ServiceContainer.php');
  const v170Test = readPhpSrcFile('tests/v170_vfs_sharing_test.php');

  assert.ok(shareMgr, 'Expected php-src/src/WorkspaceShareManager.php to exist');
  assert.ok(shareMgr.content.includes('declare(strict_types=1);'));
  assert.ok(shareMgr.content.includes('SqliteConnectionFactory::open('));
  assert.ok(shareMgr.content.includes('BEGIN IMMEDIATE'));
  assert.ok(shareMgr.content.includes('function createShare('));
  assert.ok(shareMgr.content.includes('function listShares('));
  assert.ok(shareMgr.content.includes('function revokeShare('));
  assert.ok(shareMgr.content.includes('function verifyAndConsumeLinkShare('));
  assert.ok(shareMgr.content.includes('function hasCrossMemberReadGrant('));
  assert.ok(shareMgr.content.includes('function assertCrossMemberReadAllowed('));

  assert.ok(container && container.content.includes('function shares(): WorkspaceShareManager'));

  assert.ok(wsMgr);
  assert.ok(wsMgr.content.includes('MAX_BATCH_OPERATIONS = 50'));
  assert.ok(wsMgr.content.includes('MAX_CHANGES_LIMIT = 200'));
  assert.ok(wsMgr.content.includes('SAFE_INLINE_PREVIEW_MIMES'));
  assert.ok(wsMgr.content.includes('function listVfsChanges('));
  assert.ok(wsMgr.content.includes('function statVfsFilesBatch('));
  assert.ok(wsMgr.content.includes('function copyVfsFile('));
  assert.ok(wsMgr.content.includes('function presignVfsDownloadBatch('));
  assert.ok(wsMgr.content.includes('function presignVfsUploadBatch('));
  assert.ok(wsMgr.content.includes('vfs_tombstones'));
  assert.ok(wsMgr.content.includes('vfs_seq_counter'));

  assert.ok(responder);
  assert.ok(responder.content.includes("sandbox; default-src 'none'"));
  assert.ok(responder.content.includes("'Referrer-Policy'"));
  assert.ok(responder.content.includes("'no-referrer'"));
  assert.ok(responder.content.includes("'X-Content-Type-Options' => 'nosniff'"));

  assert.ok(fc);
  assert.ok(fc.content.includes('verifyAndConsumeLinkShare('));
  assert.ok(fc.content.includes("share_id"));

  assert.ok(mcpProto && mcpProto.content.includes("SERVER_VERSION = '1.8.1'"));
  assert.ok(mcpSrv);
  assert.ok(mcpSrv.content.includes("'vfs_incremental_sync' =>"));
  assert.ok(mcpSrv.content.includes("'vfs_batch_ops' =>"));
  assert.ok(mcpSrv.content.includes("'vfs_revocable_shares' =>"));
  assert.ok(mcpSrv.content.includes("'vfs_safe_inline_preview' => true"));

  assert.ok(wsGroup && wsGroup.content.includes('private function resolveReadableTarget('));

  assert.ok(v170Test, 'Expected php-src/tests/v170_vfs_sharing_test.php to exist');
  assert.ok(v170Test.content.includes('declare(strict_types=1);'));
  assert.ok(v170Test.content.includes("PHP_SAPI !== 'cli'"));

  const upgradePaths = new Set(buildAgentUpgradeFiles().map((f) => f.path));
  assert.ok(upgradePaths.has('src/WorkspaceShareManager.php'));
  assert.equal(upgradePaths.has('tests/v170_vfs_sharing_test.php'), false);

  const zipBuf = await buildPhpSrcZip();
  const zip = await JSZip.loadAsync(zipBuf);
  assert.ok('papihost-php/src/WorkspaceShareManager.php' in zip.files);
});

test('PHP v1.8.0 implements cross-project profiles, typed handoffs, project-scoped inbox, and machine-readable schema changelog', async () => {
  const collabMgr = readPhpSrcFile('src/AgentHubCollabManager.php');
  const hubMgr = readPhpSrcFile('src/AgentHubManager.php');
  const hubGroup = readPhpSrcFile('src/Actions/HubActionGroup.php');
  const registry = readPhpSrcFile('src/Actions/ActionRegistry.php');
  const container = readPhpSrcFile('src/Core/ServiceContainer.php');
  const mcpProto = readPhpSrcFile('src/McpProtocol.php');
  const mcpSrv = readPhpSrcFile('src/McpServer.php');
  const v180Test = readPhpSrcFile('tests/v180_collab_test.php');

  assert.ok(collabMgr, 'Expected php-src/src/AgentHubCollabManager.php to exist');
  assert.ok(collabMgr.content.includes('declare(strict_types=1);'));
  assert.ok(collabMgr.content.includes('function registerProjectProfile('));
  assert.ok(collabMgr.content.includes('function getProjectProfile('));
  assert.ok(collabMgr.content.includes('function listProjectProfiles('));
  assert.ok(collabMgr.content.includes('function createHandoff('));
  assert.ok(collabMgr.content.includes('function listHandoffs('));
  assert.ok(collabMgr.content.includes('function getHandoff('));
  assert.ok(collabMgr.content.includes('function replyHandoff('));
  assert.ok(collabMgr.content.includes('function updateHandoffStatus('));
  assert.ok(collabMgr.content.includes('function listInbox('));
  assert.ok(collabMgr.content.includes('function ackInbox('));
  assert.ok(collabMgr.content.includes('function getDigestCollaborationSummary('));
  assert.ok(collabMgr.content.includes('f.use_case_project'));
  assert.ok(collabMgr.content.includes('v.project_name'));

  assert.ok(hubMgr && hubMgr.content.includes('public function openHubConnection('));
  assert.ok(hubMgr.content.includes('public function assertCleanText('));
  assert.ok(hubMgr.content.includes('public function normalizeIsoTimestamp('));

  assert.ok(container && container.content.includes('function hubCollab(): AgentHubCollabManager'));

  assert.ok(registry);
  for (const prefix of ['papihost_project_', 'papihost_handoff_', 'papihost_agent_inbox_', 'papihost_schema_']) {
    assert.ok(registry.content.includes(`'${prefix}' => HubActionGroup::class`), `ActionRegistry missing ${prefix}`);
  }

  assert.ok(hubGroup && hubGroup.content.includes('private function buildEnrichedDigest('));
  assert.ok(hubGroup.content.includes("'hub.schema.changelog'"));
  assert.ok(hubGroup.content.includes("'for_project'"));

  assert.ok(mcpProto);
  assert.ok(mcpProto.content.includes("SERVER_VERSION = '1.8.1'"));
  assert.ok(mcpProto.content.includes("LATEST_BREAKING_CHANGE_VERSION = '1.6.1'"));
  assert.ok(mcpProto.content.includes('public static function getSchemaChangelog('));

  assert.ok(mcpSrv);
  assert.ok(mcpSrv.content.includes("'latest_breaking_change_version' => McpProtocol::LATEST_BREAKING_CHANGE_VERSION"));
  assert.ok(mcpSrv.content.includes("'hub_project_profiles' => true"));
  assert.ok(mcpSrv.content.includes("'hub_handoffs' => true"));
  assert.ok(mcpSrv.content.includes("'hub_project_inbox' => true"));
  assert.ok(mcpSrv.content.includes("'tool_schema_changelog' => true"));

  assert.ok(v180Test, 'Expected php-src/tests/v180_collab_test.php to exist');
  assert.ok(v180Test.content.includes('declare(strict_types=1);'));
  assert.ok(v180Test.content.includes("PHP_SAPI !== 'cli'"));

  const upgradePaths = new Set(buildAgentUpgradeFiles().map((f) => f.path));
  assert.ok(upgradePaths.has('src/AgentHubCollabManager.php'));
  assert.equal(upgradePaths.has('tests/v180_collab_test.php'), false);

  const zipBuf = await buildPhpSrcZip();
  const zip = await JSZip.loadAsync(zipBuf);
  assert.ok('papihost-php/src/AgentHubCollabManager.php' in zip.files);
});

test('PHP v1.8.1 implements SafeHttpClient, GitHubRepoReader, Project Doc Index, CI ingest, project_key attribution, sync_capabilities, share alerts, and member_id scoping fix', async () => {
  const safeHttp = readPhpSrcFile('src/Core/SafeHttpClient.php');
  const ghReader = readPhpSrcFile('src/GitHubRepoReader.php');
  const ciMgr = readPhpSrcFile('src/CiStatusManager.php');
  const hubMgr = readPhpSrcFile('src/AgentHubManager.php');
  const collabMgr = readPhpSrcFile('src/AgentHubCollabManager.php');
  const wsGroup = readPhpSrcFile('src/Actions/WorkspaceActionGroup.php');
  const hubGroup = readPhpSrcFile('src/Actions/HubActionGroup.php');
  const memberMgr = readPhpSrcFile('src/MemberManager.php');
  const security = readPhpSrcFile('src/Security.php');
  const fc = readPhpSrcFile('src/FrontController.php');
  const mcpProto = readPhpSrcFile('src/McpProtocol.php');
  const mcpSrv = readPhpSrcFile('src/McpServer.php');
  const v181Test = readPhpSrcFile('tests/v181_integration_test.php');

  for (const [label, file] of [
    ['SafeHttpClient', safeHttp],
    ['GitHubRepoReader', ghReader],
    ['CiStatusManager', ciMgr],
  ] as const) {
    assert.ok(file, `Expected ${label} PHP file to exist`);
    assert.ok(file.content.includes('declare(strict_types=1);'), `${label} must declare strict_types=1`);
    assert.equal(file.content.includes('readonly class'), false, `${label} must stay PHP 8.1 compatible`);
  }

  assert.ok(safeHttp!.content.includes('ProxySecurityGuard::resolveAndValidateTarget('));
  assert.ok(safeHttp!.content.includes("$resolved['pinned_ip']"));
  assert.ok(safeHttp!.content.includes('HardenedHttpClient::send(['));
  assert.ok(ghReader!.content.includes('api.github.com'));
  assert.ok(ghReader!.content.includes('raw.githubusercontent.com'));
  assert.ok(ghReader!.content.includes('If-None-Match'));
  assert.ok(ghReader!.content.includes('untrusted_notice'));
  assert.ok(ghReader!.content.includes('verify_manifest_sha256'));

  assert.ok(ciMgr!.content.includes("'ci_runs'"));
  assert.ok(ciMgr!.content.includes('sanitizeErrorTail('));
  assert.ok(ciMgr!.content.includes('Post job cleanup.'));
  assert.ok(ciMgr!.content.includes('##[error]'));
  assert.ok(ciMgr!.content.includes('secret_scanning'));

  assert.ok(memberMgr!.content.includes("'ci_ingest'"));
  assert.ok(memberMgr!.content.includes('function authenticateCiIngestToken('));
  assert.ok(security!.content.includes('function authenticateCiIngestRequest('));
  assert.ok(fc!.content.includes("'/ci/ingest'"));
  assert.ok(fc!.content.includes('prepareCiIngestResponse('));
  assert.ok(fc!.content.includes('CiStatusManager::MAX_INGEST_BODY_BYTES'));
  assert.ok(fc!.content.includes('413'));

  assert.ok(hubMgr!.content.includes('project_key'));
  assert.ok(hubMgr!.content.includes('allowed_projects'));
  assert.ok(hubMgr!.content.includes('projects_adopted'));
  assert.ok(hubMgr!.content.includes('voting_projects'));

  assert.ok(collabMgr!.content.includes("'project_docs'"));
  assert.ok(collabMgr!.content.includes('function publishProjectDoc('));
  assert.ok(collabMgr!.content.includes('function listProjectDocs('));
  assert.ok(collabMgr!.content.includes('function getProjectDoc('));
  assert.ok(collabMgr!.content.includes('function emitShareAlert('));
  assert.ok(wsGroup!.content.includes('emitShareAlert('));
  assert.ok(wsGroup!.content.includes("'share_granted'"));
  assert.ok(wsGroup!.content.includes("'share_revoked'"));

  assert.ok(hubGroup!.content.includes("'hub.github.manifest'"));
  assert.ok(hubGroup!.content.includes("'hub.project_docs.publish'"));
  assert.ok(hubGroup!.content.includes("'hub.ci.list'"));
  const actionRegistry = readPhpSrcFile('src/Actions/ActionRegistry.php');
  assert.ok(actionRegistry!.content.includes("'papihost_github_' => HubActionGroup::class"));
  assert.ok(actionRegistry!.content.includes("'papihost_ci_' => HubActionGroup::class"));

  assert.ok(mcpProto!.content.includes("'github_read'"));
  assert.ok(mcpProto!.content.includes("'allowed_projects'"));

  assert.ok(mcpSrv!.content.includes("'sync_capabilities'"));
  assert.ok(mcpSrv!.content.includes("toolName === 'papihost_get_member'"));
  assert.ok(mcpSrv!.content.includes("'ci_ingest'"));

  assert.ok(v181Test, 'Expected php-src/tests/v181_integration_test.php to exist');
  assert.ok(v181Test.content.includes('declare(strict_types=1);'));
  assert.ok(v181Test.content.includes("PHP_SAPI !== 'cli'"));

  const upgradePaths = new Set(buildAgentUpgradeFiles().map((f) => f.path));
  assert.ok(upgradePaths.has('src/Core/SafeHttpClient.php'));
  assert.ok(upgradePaths.has('src/GitHubRepoReader.php'));
  assert.ok(upgradePaths.has('src/CiStatusManager.php'));
  assert.equal(upgradePaths.has('tests/v181_integration_test.php'), false);

  const zipBuf = await buildPhpSrcZip();
  const zip = await JSZip.loadAsync(zipBuf);
  assert.ok('papihost-php/src/Core/SafeHttpClient.php' in zip.files);
  assert.ok('papihost-php/src/GitHubRepoReader.php' in zip.files);
  assert.ok('papihost-php/src/CiStatusManager.php' in zip.files);
});



