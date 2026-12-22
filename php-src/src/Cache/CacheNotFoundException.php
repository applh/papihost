<?php
declare(strict_types=1);

namespace PapiHost\Cache;

/**
 * Thrown when a requested cache entry or source archive item does not exist.
 */
final class CacheNotFoundException extends CacheException
{
}
