<?php
declare(strict_types=1);

namespace PapiHost;

/**
 * Typed domain exception for MCP v1.4 error envelopes.
 */
final class McpException extends \RuntimeException
{
    public const DB_NOT_FOUND = 'DB_NOT_FOUND';
    public const FILE_NOT_FOUND = 'FILE_NOT_FOUND';
    public const CONFLICT = 'CONFLICT';
    public const VALIDATION_ERROR = 'VALIDATION_ERROR';
    public const QUOTA_EXCEEDED = 'QUOTA_EXCEEDED';
    public const RATE_LIMITED = 'RATE_LIMITED';
    public const UNAUTHORIZED = 'UNAUTHORIZED';
    public const FORBIDDEN = 'FORBIDDEN';
    public const TIMEOUT = 'TIMEOUT';
    public const INTERNAL_ERROR = 'INTERNAL_ERROR';

    private string $errorCode;
    /** @var array<string, mixed> */
    private array $details;
    private int $httpStatus;

    /**
     * @param array<string, mixed> $details
     */
    public function __construct(
        string $errorCode,
        string $message,
        array $details = [],
        int $httpStatus = 400,
        ?\Throwable $previous = null
    ) {
        parent::__construct($message, 0, $previous);
        $this->errorCode = $errorCode;
        $this->details = $details;
        $this->httpStatus = $httpStatus;
    }

    public function errorCode(): string
    {
        return $this->errorCode;
    }

    /**
     * @return array<string, mixed>
     */
    public function details(): array
    {
        return $this->details;
    }

    public function httpStatus(): int
    {
        return $this->httpStatus;
    }
}
