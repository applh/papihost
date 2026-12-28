<?php
declare(strict_types=1);

namespace PapiHost;

/**
 * Structured MCP v1.4 domain exception carrying a stable error code,
 * HTTP status hint, and optional structured details.
 */
final class McpException extends \RuntimeException
{
    public const VALIDATION_ERROR = 'VALIDATION_ERROR';
    public const UNAUTHORIZED = 'UNAUTHORIZED';
    public const FORBIDDEN = 'FORBIDDEN';
    public const FILE_NOT_FOUND = 'FILE_NOT_FOUND';
    public const DB_NOT_FOUND = 'DB_NOT_FOUND';
    public const CONFLICT = 'CONFLICT';
    public const QUOTA_EXCEEDED = 'QUOTA_EXCEEDED';
    public const RATE_LIMITED = 'RATE_LIMITED';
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
        parent::__construct($message, $httpStatus, $previous);
        $this->errorCode = $errorCode;
        $this->details = $details;
        $this->httpStatus = $httpStatus;
    }

    public function getErrorCode(): string
    {
        return $this->errorCode;
    }

    /**
     * @return array<string, mixed>
     */
    public function getDetails(): array
    {
        return $this->details;
    }

    public function getHttpStatus(): int
    {
        return $this->httpStatus;
    }
}
