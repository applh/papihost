<?php
declare(strict_types=1);

/**
 * PapiHost Shared Hosting Secure REST API Front Controller (Document Root)
 *
 * Set your web server DocumentRoot to public/ so only index.php, api.php,
 * and .htaccess are web-accessible. Confidential config, classes, CLI scripts,
 * and runtime storage remain outside public/.
 *
 * Works directly via /api.php?action=<action> (no mod_rewrite required)
 * or via clean URLs /api/<action> when .htaccess rewriting is enabled.
 */

require_once dirname(__DIR__) . '/bootstrap.php';

(new PapiHost\Application())->handleHttpRequest();
