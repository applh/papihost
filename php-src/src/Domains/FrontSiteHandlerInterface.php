<?php
declare(strict_types=1);

namespace PapiHost\Domains;

/**
 * Strategy contract for multi-domain front-site HTTP handlers
 * (`static`, `single_html`, `zip_site`, and `proxy`).
 */
interface FrontSiteHandlerInterface
{
    /**
     * Evaluates a hosted-domain HTTP request and returns a structured response plan
     * (or `null` when the handler declines to serve the path so FrontController can fall back).
     *
     * @param array<string, mixed> $domainConfig
     * @param array<string, mixed> $server
     * @return array<string, mixed>|null
     */
    public function prepareResponse(
        array $domainConfig,
        string $requestHost,
        string $rawUriPath,
        array $server
    ): ?array;
}
