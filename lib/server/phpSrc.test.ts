import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  buildAgentUpgradeFiles,
  buildPhpSrcZip,
  classifyPhpSrcExposure,
  generateConfigPhpContent,
  listPhpSrcFiles,
  readPhpSrcFile,
} from './phpSrc';

test('public/ document root contains only required web and SEO entry files', () => {
  const files = listPhpSrcFiles();
  const publicPaths = files.filter((f) => f.exposure === 'public').map((f) => f.path);

  assert.deepEqual(publicPaths, [
    'public/.htaccess',
    'public/api.php',
    'public/index.php',
    'public/mcp.php',
    'public/robots.txt',
    'public/sitemap.xml',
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
    'src/ContactMailer.php',
    'src/DatabaseManager.php',
    'src/Deployer.php',
    'src/FileManager.php',
    'src/MailService.php',
    'src/McpServer.php',
    'src/MemberManager.php',
    'src/Security.php',
    'src/SeoControl.php',
    'src/SystemInspector.php',
    'src/WorkspaceManager.php',
    'storage/.htaccess',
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

test('PHP entry points bootstrap from outside public/ and landing page implements applh.com SEO & ecosystem showcases', () => {
  const apiPhp = readPhpSrcFile('public/api.php');
  const mcpPhp = readPhpSrcFile('public/mcp.php');
  const mcpServerPhp = readPhpSrcFile('src/McpServer.php');
  const indexPhp = readPhpSrcFile('public/index.php');
  const robotsTxt = readPhpSrcFile('public/robots.txt');
  const sitemapXml = readPhpSrcFile('public/sitemap.xml');
  const contactMailer = readPhpSrcFile('src/ContactMailer.php');
  const seoControl = readPhpSrcFile('src/SeoControl.php');
  const cronPhp = readPhpSrcFile('bin/cron.php');
  const configHtaccess = readPhpSrcFile('config/.htaccess');
  const storageHtaccess = readPhpSrcFile('storage/.htaccess');
  const publicHtaccess = readPhpSrcFile('public/.htaccess');

  assert.ok(apiPhp && apiPhp.content.includes("require_once dirname(__DIR__) . '/bootstrap.php';"));
  assert.ok(apiPhp.content.includes('(new PapiHost\\Application())->handleHttpRequest();'));
  assert.ok(mcpPhp && mcpPhp.content.includes("require_once dirname(__DIR__) . '/bootstrap.php';"));
  assert.ok(mcpPhp.content.includes('(new PapiHost\\McpServer())->handleHttpRequest();'));
  assert.ok(mcpServerPhp && mcpServerPhp.content.includes('papihost-php-mcp'));
  assert.ok(mcpServerPhp.content.includes('authenticateMcpRequest()'));
  assert.ok(mcpServerPhp.content.includes('validateMcpOrigin()'));
  assert.ok(mcpServerPhp.content.includes('papihost_host_health'));
  assert.ok(indexPhp && indexPhp.content.includes("require_once dirname(__DIR__) . '/bootstrap.php';"));
  assert.ok(indexPhp.content.includes('applh.com'));
  assert.ok(indexPhp.content.includes('https://fraise.ai.studio'));
  assert.ok(indexPhp.content.includes('https://formations.ai.studio'));
  assert.ok(indexPhp.content.includes('application/ld+json'));
  assert.ok(indexPhp.content.includes('rel="canonical"'));
  assert.ok(indexPhp.content.includes('PapiHost\\SeoControl'));
  assert.equal(indexPhp.content.includes('mailto:'), false);
  assert.equal(indexPhp.content.includes('publicContactEmail'), false);
  assert.ok(robotsTxt && robotsTxt.content.includes('Disallow: /'));
  assert.ok(sitemapXml && sitemapXml.content.includes('<urlset'));
  assert.ok(seoControl && seoControl.content.includes('SEO_INDEXING_ENABLED'));
  assert.ok(seoControl.content.includes('noindex, nofollow'));
  assert.ok(contactMailer && contactMailer.content.includes("DEFAULT_EMAIL = 'contact@applh.com'"));
  assert.ok(contactMailer.content.includes('CONTACT_FROM_EMAIL'));
  assert.ok(contactMailer.content.includes('CONTACT_TO_EMAIL'));
  assert.ok(cronPhp && cronPhp.content.includes("PHP_SAPI !== 'cli'"));
  assert.ok(configHtaccess && configHtaccess.content.includes('Require all denied'));
  assert.ok(storageHtaccess && storageHtaccess.content.includes('Require all denied'));
  assert.ok(publicHtaccess && publicHtaccess.content.includes('RewriteBase /'));
  assert.ok(publicHtaccess.content.includes('RewriteRule ^mcp$ mcp.php [QSA,L]'));
  assert.ok(publicHtaccess.content.includes('index.php?__seo=robots'));
  assert.ok(publicHtaccess.content.includes('index.php?__seo=sitemap'));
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

  assert.ok(entryNames.includes('papihost-php/public/api.php'));
  assert.ok(entryNames.includes('papihost-php/public/mcp.php'));
  assert.ok(entryNames.includes('papihost-php/public/index.php'));
  assert.ok(entryNames.includes('papihost-php/public/robots.txt'));
  assert.ok(entryNames.includes('papihost-php/public/sitemap.xml'));
  assert.ok(entryNames.includes('papihost-php/public/.htaccess'));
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

test('buildAgentUpgradeFiles includes canonical runtime files with sha256 and never overwrites config.php or storage data', () => {
  const files = buildAgentUpgradeFiles();
  const paths = new Set(files.map((f) => f.path));

  assert.ok(paths.has('bootstrap.php'));
  assert.ok(paths.has('public/api.php'));
  assert.ok(paths.has('public/mcp.php'));
  assert.ok(paths.has('src/McpServer.php'));
  assert.ok(paths.has('src/Deployer.php'));
  assert.ok(paths.has('src/Application.php'));
  assert.equal(paths.has('config/config.php'), false);
  for (const file of files) {
    assert.equal(file.path.startsWith('storage/data/'), false);
    assert.equal(file.path.startsWith('storage/backups/'), false);
    assert.equal(file.path.startsWith('storage/workspaces/'), false);
    assert.match(file.sha256, /^[a-f0-9]{64}$/);
  }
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

