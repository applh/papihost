<?php
declare(strict_types=1);

namespace PapiHost;

/**
 * Single front controller for all public HTTP requests routed through public/index.php.
 * Keeps public/ strictly limited to index.php and a minimal .htaccess file while
 * eliminating Apache MultiViews basename collisions (/mcp, /api/*) on shared hosts like IONOS.
 */
final class FrontController
{
    public function handle(): never
    {
        $explicitRoute = strtolower(trim((string) ($_GET['__route'] ?? '')));
        $explicitSeo = strtolower(trim((string) ($_GET['__seo'] ?? '')));
        $path = $this->resolvePath();

        if ($explicitRoute === 'mcp' || $path === '/mcp' || $path === '/mcp.php') {
            (new McpServer())->handleHttpRequest();
        }

        if ($explicitRoute === 'api' || $path === '/api.php') {
            (new Application())->handleHttpRequest();
        }

        if (preg_match('#^/api/([a-zA-Z0-9._-]{1,64})$#', $path, $matches) === 1) {
            (new Application())->handleHttpRequest($matches[1]);
        }

        if ($explicitSeo === 'robots' || $path === '/robots.txt') {
            (new SeoControl())->sendRobotsTxt();
        }

        if ($explicitSeo === 'sitemap' || $path === '/sitemap.xml') {
            (new SeoControl())->sendSitemapXml();
        }

        if ($path === '/' || $path === '/index.php') {
            (new LandingPage())->render();
        }

        http_response_code(404);
        header('Content-Type: text/plain; charset=utf-8');
        header('X-Content-Type-Options: nosniff');
        header('Cache-Control: no-store, max-age=0');
        echo "404 Not Found\n";
        exit;
    }

    private function resolvePath(): string
    {
        $requestUri = (string) ($_SERVER['REQUEST_URI'] ?? '/');
        $uriPath = (string) (parse_url($requestUri, PHP_URL_PATH) ?: '/');

        $scriptDir = str_replace('\\', '/', dirname((string) ($_SERVER['SCRIPT_NAME'] ?? '/index.php')));
        if ($scriptDir !== '/' && $scriptDir !== '.' && str_starts_with($uriPath, $scriptDir . '/')) {
            $uriPath = substr($uriPath, strlen($scriptDir)) ?: '/';
        } elseif ($scriptDir !== '/' && $scriptDir !== '.' && $uriPath === $scriptDir) {
            $uriPath = '/';
        }

        $trimmed = trim($uriPath, '/');
        return $trimmed === '' ? '/' : '/' . $trimmed;
    }
}
