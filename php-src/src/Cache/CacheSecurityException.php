<?php
declare(strict_types=1);

namespace PapiHost\Cache;

/**
 * Thrown when a cache operation rejects an unsafe host, path, archive entry, or payload.
 */
final class CacheSecurityException extends CacheException
{
}
