<?php
declare(strict_types=1);

namespace PapiHost\Cache;

/**
 * Authorization contract gating private workspace file delivery.
 *
 * Implementations MUST fail closed (return false on any invalid or
 * unauthenticated request) and MUST release any active PHP session lock
 * (`session_write_close()`) before returning so parallel browser requests
 * are never serialized behind disk or streaming I/O.
 */
interface WorkspaceAccessInterface
{
    /**
     * Authorizes the current HTTP request to access `$entryPath` inside
     * `$memberId`'s private workspace archive.
     */
    public function authorize(string $memberId, string $entryPath): bool;
}
