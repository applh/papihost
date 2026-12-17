import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  buildPhpSrcZip,
  classifyPhpSrcExposure,
  generateConfigPhpContent,
  listPhpSrcFiles,
  readPhpSrcFile,
} from './phpSrc';

test('public/ document root contains only required web entry files', () => {
  const files = listPhpSrcFiles();
  const publicPaths = files.filter((f) => f.exposure === 'public').map((f) => f.path);

  assert.deepEqual(publicPaths, ['public/.htaccess', 'public/api.php', 'public/index.php']);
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
    'src/DatabaseManager.php',
    'src/Deployer.php',
    'src/FileManager.php',
    'src/Security.php',
    'src/SystemInspector.php',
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

test('PHP entry points bootstrap from outside public/ and private dirs enforce defense-in-depth', () => {
  const apiPhp = readPhpSrcFile('public/api.php');
  const indexPhp = readPhpSrcFile('public/index.php');
  const cronPhp = readPhpSrcFile('bin/cron.php');
  const configHtaccess = readPhpSrcFile('config/.htaccess');
  const storageHtaccess = readPhpSrcFile('storage/.htaccess');
  const publicHtaccess = readPhpSrcFile('public/.htaccess');

  assert.ok(apiPhp && apiPhp.content.includes("require_once dirname(__DIR__) . '/bootstrap.php';"));
  assert.ok(apiPhp.content.includes('(new PapiHost\\Application())->handleHttpRequest();'));
  assert.ok(indexPhp && indexPhp.content.includes("require_once dirname(__DIR__) . '/bootstrap.php';"));
  assert.ok(cronPhp && cronPhp.content.includes("PHP_SAPI !== 'cli'"));
  assert.ok(configHtaccess && configHtaccess.content.includes('Require all denied'));
  assert.ok(storageHtaccess && storageHtaccess.content.includes('Require all denied'));
  assert.ok(publicHtaccess && publicHtaccess.content.includes('RewriteBase /'));
  assert.equal(publicHtaccess.content.includes('ServerSignature'), false);
  assert.equal(publicHtaccess.content.includes('MultiViews'), false);
  assert.equal(publicHtaccess.content.includes('SetEnvIfNoCase ^X-PapiHost-'), false);
});

test('generateConfigPhpContent outputs private storage paths and handles all site_root modes', () => {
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
  assert.ok(isolated.includes("'read_only' => true,"));

  const siblingPublicHtml = generateConfigPhpContent({
    apiKey: 'pk_test1234',
    hmacSecret: 'secret_abc1234567890',
    siteRoot: 'public_html',
  });
  assert.ok(siblingPublicHtml.includes("'site_root' => dirname($baseDir) . '/public_html',"));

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
    siteRoot: 'public_html',
  });
  const zipWithConfig = await JSZip.loadAsync(zipWithConfigBuf);
  const entryNames = Object.keys(zipWithConfig.files);

  assert.ok(entryNames.includes('papihost-php/public/api.php'));
  assert.ok(entryNames.includes('papihost-php/public/index.php'));
  assert.ok(entryNames.includes('papihost-php/public/.htaccess'));
  assert.ok(entryNames.includes('papihost-php/config/config.php'));
  assert.ok(entryNames.includes('papihost-php/storage/data/'));
  assert.ok(entryNames.includes('papihost-php/storage/backups/'));
  assert.equal(entryNames.includes('papihost-php/config.php'), false);
  assert.equal(entryNames.includes('papihost-php/public/config.php'), false);

  const generatedConfig = await zipWithConfig.file('papihost-php/config/config.php')?.async('string');
  assert.ok(generatedConfig && generatedConfig.includes('pk_1234567890ab'));

  const zipWithoutConfigBuf = await buildPhpSrcZip();
  const zipWithoutConfig = await JSZip.loadAsync(zipWithoutConfigBuf);
  assert.equal(Boolean(zipWithoutConfig.file('papihost-php/config/config.php')), false);
});
