<?php
declare(strict_types=1);

namespace PapiHost\Actions;

use PapiHost\Core\ServiceContainer;
use PapiHost\McpException;
use PapiHost\WorkspaceManager;

/**
 * Domain action and MCP tool module for isolated Member Virtual Workspaces:
 * SQLite databases, granted MariaDB aliases, ZIP VFS, KV/TTL store, and
 * scheduled/signed webhooks (workspace.* / papihost_workspace_*).
 */
final class WorkspaceActionGroup implements ActionGroupInterface
{
    public function domain(): string
    {
        return 'workspace';
    }

    public function restActionPrefixes(): array
    {
        return ['workspace.'];
    }

    public function mcpToolPrefixes(): array
    {
        return ['papihost_workspace_'];
    }

    public function writeActions(): array
    {
        return [
            'workspace.db.create',
            'workspace.db.drop',
            'workspace.db.batch',
            'workspace.db.backup_to_vfs',
            'workspace.mariadb.batch',
            'workspace.vfs.write',
            'workspace.vfs.write_batch',
            'workspace.vfs.move',
            'workspace.vfs.copy',
            'workspace.vfs.delete',
            'workspace.vfs.import',
            'workspace.share.create',
            'workspace.share.revoke',
            'workspace.kv.set',
            'workspace.kv.incr',
            'workspace.kv.delete',
            'workspace.schedule.create',
            'workspace.schedule.delete',
            'workspace.schedule.run_now',
            'workspace.schedule.replay',
            'workspace.webhook.send',
        ];
    }

    public function rootAdminOnlyTools(): array
    {
        return [];
    }

    public function memberAllowedTools(): array
    {
        return [
            'papihost_workspace_status',
            'papihost_workspace_db_list',
            'papihost_workspace_db_create',
            'papihost_workspace_db_drop',
            'papihost_workspace_db_query',
            'papihost_workspace_db_query_readonly',
            'papihost_workspace_db_batch',
            'papihost_workspace_db_info',
            'papihost_workspace_db_backup_to_vfs',
            'papihost_workspace_mariadb_list',
            'papihost_workspace_mariadb_query',
            'papihost_workspace_mariadb_batch',
            'papihost_workspace_vfs_list',
            'papihost_workspace_vfs_changes',
            'papihost_workspace_vfs_read',
            'papihost_workspace_vfs_stat',
            'papihost_workspace_vfs_stat_batch',
            'papihost_workspace_vfs_write',
            'papihost_workspace_vfs_write_batch',
            'papihost_workspace_vfs_move',
            'papihost_workspace_vfs_copy',
            'papihost_workspace_vfs_search',
            'papihost_workspace_vfs_presign_download',
            'papihost_workspace_vfs_presign_download_batch',
            'papihost_workspace_vfs_presign_upload',
            'papihost_workspace_vfs_presign_upload_batch',
            'papihost_workspace_vfs_delete',
            'papihost_workspace_vfs_export',
            'papihost_workspace_vfs_import',
            'papihost_workspace_share_create',
            'papihost_workspace_share_list',
            'papihost_workspace_share_revoke',
            'papihost_workspace_kv_get',
            'papihost_workspace_kv_set',
            'papihost_workspace_kv_incr',
            'papihost_workspace_kv_delete',
            'papihost_workspace_kv_list',
            'papihost_workspace_schedule_create',
            'papihost_workspace_schedule_list',
            'papihost_workspace_schedule_delete',
            'papihost_workspace_schedule_runs',
            'papihost_workspace_schedule_run_now',
            'papihost_workspace_schedule_replay',
            'papihost_workspace_webhook_send',
        ];
    }

    public function dispatchRest(string $action, array $body, ServiceContainer $services): ?array
    {
        return match ($action) {
            'workspace.status' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->getWorkspaceStatus($memberId, $quota)
            ),

            'workspace.db.list' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->listDatabases($memberId, $quota)
            ),

            'workspace.db.create' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->createDatabase(
                    $memberId,
                    (string) ($body['db_name'] ?? ''),
                    $quota
                )
            ),

            'workspace.db.drop' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->dropDatabase(
                    $memberId,
                    (string) ($body['db_name'] ?? ''),
                    $quota
                )
            ),

            'workspace.db.query' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->queryDatabase(
                    $memberId,
                    (string) ($body['db_name'] ?? 'main'),
                    (string) ($body['mode'] ?? 'tables'),
                    $body,
                    $quota
                )
            ),

            'workspace.db.query_readonly' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->queryDatabaseReadOnly(
                    $memberId,
                    (string) ($body['db_name'] ?? 'main'),
                    (string) ($body['sql'] ?? ''),
                    is_array($body['params'] ?? null) ? $body['params'] : [],
                    (int) ($body['max_rows'] ?? 500),
                    $quota
                )
            ),

            'workspace.db.batch' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->batchDatabase(
                    $memberId,
                    (string) ($body['db_name'] ?? 'main'),
                    is_array($body['statements'] ?? null) ? $body['statements'] : [],
                    (bool) ($body['auto_create'] ?? false),
                    (bool) ($body['dry_run'] ?? false),
                    (bool) ($body['read_only'] ?? false),
                    $quota
                )
            ),

            'workspace.db.info' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->getDatabaseInfo(
                    $memberId,
                    (string) ($body['db_name'] ?? 'main')
                )
            ),

            'workspace.db.backup_to_vfs' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->backupDatabaseToVfs(
                    $memberId,
                    (string) ($body['db_name'] ?? 'main'),
                    (string) ($body['vfs_path'] ?? ''),
                    (bool) ($body['dry_run'] ?? false),
                    $quota
                )
            ),

            'workspace.mariadb.list' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->mariadb()->listWorkspaceDatabases($memberId)
            ),

            'workspace.mariadb.query' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->mariadb()->executeWorkspaceQuery(
                    $memberId,
                    (string) ($body['alias'] ?? ''),
                    (string) ($body['mode'] ?? 'tables'),
                    $body
                )
            ),

            'workspace.mariadb.batch' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->mariadb()->executeWorkspaceBatch(
                    $memberId,
                    (string) ($body['alias'] ?? ''),
                    is_array($body['statements'] ?? null) ? $body['statements'] : [],
                    (bool) ($body['dry_run'] ?? false),
                    (bool) ($body['read_only'] ?? false)
                )
            ),

            'workspace.vfs.list' => $this->withActiveMember(
                $body,
                $services,
                function (string $memberId, int $quota, WorkspaceManager $ws) use ($body, $services): array {
                    $prefix = (string) ($body['prefix'] ?? '');
                    $target = $this->resolveReadableTarget($body, $services, $memberId, $quota, null, null, $prefix);
                    return $ws->listVfs(
                        $target['target_member_id'],
                        $prefix,
                        (string) ($body['search'] ?? ''),
                        $target['target_quota']
                    );
                }
            ),

            'workspace.vfs.changes' => $this->withActiveMember(
                $body,
                $services,
                function (string $memberId, int $quota, WorkspaceManager $ws) use ($body, $services): array {
                    $prefix = (string) ($body['prefix'] ?? '');
                    $target = $this->resolveReadableTarget($body, $services, $memberId, $quota, null, null, $prefix);
                    return $ws->listVfsChanges($target['target_member_id'], $body);
                }
            ),

            'workspace.vfs.read' => $this->withActiveMember(
                $body,
                $services,
                function (string $memberId, int $quota, WorkspaceManager $ws) use ($body, $services): array {
                    $path = (string) ($body['path'] ?? '');
                    $target = $this->resolveReadableTarget($body, $services, $memberId, $quota, $path);
                    return $ws->readVfsFile($target['target_member_id'], $path);
                }
            ),

            'workspace.vfs.stat' => $this->withActiveMember(
                $body,
                $services,
                function (string $memberId, int $quota, WorkspaceManager $ws) use ($body, $services): array {
                    $path = (string) ($body['path'] ?? '');
                    $target = $this->resolveReadableTarget($body, $services, $memberId, $quota, $path);
                    return $ws->statVfsFile($target['target_member_id'], $path);
                }
            ),

            'workspace.vfs.stat_batch' => $this->withActiveMember(
                $body,
                $services,
                function (string $memberId, int $quota, WorkspaceManager $ws) use ($body, $services): array {
                    $paths = is_array($body['paths'] ?? null) ? $body['paths'] : [];
                    $target = $this->resolveReadableTarget($body, $services, $memberId, $quota, null, $paths);
                    return $ws->statVfsFilesBatch($target['target_member_id'], $paths);
                }
            ),

            'workspace.vfs.write' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->writeVfsFile(
                    $memberId,
                    (string) ($body['path'] ?? ''),
                    (string) ($body['content'] ?? ''),
                    (($body['encoding'] ?? 'utf-8') === 'base64'),
                    $quota,
                    $body
                )
            ),

            'workspace.vfs.write_batch' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->writeVfsFilesBatch(
                    $memberId,
                    is_array($body['files'] ?? null)
                        ? $body['files']
                        : (is_array($body['items'] ?? null) ? $body['items'] : []),
                    $quota,
                    $body
                )
            ),

            'workspace.vfs.move' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->moveVfsFile(
                    $memberId,
                    (string) ($body['from_path'] ?? $body['from'] ?? ''),
                    (string) ($body['to_path'] ?? $body['to'] ?? ''),
                    array_key_exists('overwrite', $body) ? (bool) $body['overwrite'] : true,
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            'workspace.vfs.copy' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->copyVfsFile(
                    $memberId,
                    (string) ($body['source_path'] ?? ''),
                    (string) ($body['dest_path'] ?? ''),
                    $quota,
                    $body
                )
            ),

            'workspace.vfs.search' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->searchVfsFiles(
                    $memberId,
                    (string) ($body['query'] ?? ''),
                    (string) ($body['prefix'] ?? ''),
                    (bool) ($body['is_regex'] ?? false),
                    (bool) ($body['case_sensitive'] ?? false),
                    (int) ($body['max_results'] ?? 40)
                )
            ),

            'workspace.vfs.presign_download' => $this->withActiveMember(
                $body,
                $services,
                function (string $memberId, int $quota, WorkspaceManager $ws) use ($body, $services): array {
                    $path = (string) ($body['path'] ?? '');
                    $target = $this->resolveReadableTarget($body, $services, $memberId, $quota, $path);
                    return $ws->presignVfsDownload(
                        $target['target_member_id'],
                        $path,
                        (int) ($body['expires_in_seconds'] ?? $body['ttl_seconds'] ?? 900),
                        (string) ($body['disposition'] ?? 'attachment')
                    );
                }
            ),

            'workspace.vfs.presign_download_batch' => $this->withActiveMember(
                $body,
                $services,
                function (string $memberId, int $quota, WorkspaceManager $ws) use ($body, $services): array {
                    $entries = is_array($body['entries'] ?? null) ? $body['entries'] : [];
                    $target = $this->resolveReadableTarget($body, $services, $memberId, $quota, null, $entries);
                    return $ws->presignVfsDownloadBatch($target['target_member_id'], $entries, $body);
                }
            ),

            'workspace.vfs.presign_upload' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->presignVfsUpload(
                    $memberId,
                    (string) ($body['path'] ?? ''),
                    [
                        'expires_in_seconds' => (int) ($body['expires_in_seconds'] ?? $body['ttl_seconds'] ?? 900),
                        'max_bytes' => $body['max_bytes'] ?? null,
                        'expected_sha256' => $body['expected_sha256'] ?? $body['sha256'] ?? '',
                        'overwrite' => array_key_exists('overwrite', $body) ? (bool) $body['overwrite'] : true,
                    ]
                )
            ),

            'workspace.vfs.presign_upload_batch' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->presignVfsUploadBatch(
                    $memberId,
                    is_array($body['entries'] ?? null) ? $body['entries'] : [],
                    $body
                )
            ),

            'workspace.vfs.delete' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->deleteVfsPath(
                    $memberId,
                    (string) ($body['path'] ?? ''),
                    (bool) ($body['recursive'] ?? false),
                    $quota,
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            'workspace.vfs.export' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->exportVfsZip($memberId, $quota)
            ),

            'workspace.vfs.import' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId, int $quota, WorkspaceManager $ws): array => $ws->importVfsZip(
                    $memberId,
                    (string) ($body['zip_base64'] ?? ''),
                    (string) ($body['mode'] ?? 'replace'),
                    $quota
                )
            ),

            // --- Revocable VFS Share Links & Cross-Member Prefix Read Grants (v1.7.0 + v1.8.1 inbox alerts) ---
            'workspace.share.create' => $this->withActiveMember(
                $body,
                $services,
                static function (string $memberId, int $quota, WorkspaceManager $ws) use ($body, $services): array {
                    $actor = is_string($body['_actor'] ?? null) && trim($body['_actor']) !== '' ? trim($body['_actor']) : 'rest';
                    $res = $services->shares()->createShare($memberId, $body, $ws, $services->members(), $actor);
                    if (empty($res['dry_run']) && is_array($res['share'] ?? null) && ($res['share']['share_type'] ?? '') === 'member_grant') {
                        try {
                            $res['inbox_alerts_emitted'] = $services->hubCollab()->emitShareAlert(
                                'share_granted',
                                $res['share'],
                                ['actor' => $actor, 'member_id' => $memberId, 'tier' => 'member']
                            );
                        } catch (\Throwable) {
                            // Non-fatal: share creation succeeds even if hub inbox is disabled
                        }
                    }
                    return $res;
                }
            ),

            'workspace.share.list' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->shares()->listShares(
                    $memberId,
                    (string) ($body['scope'] ?? 'all'),
                    (string) ($body['status'] ?? 'active'),
                    (int) ($body['limit'] ?? 100)
                )
            ),

            'workspace.share.revoke' => $this->withActiveMember(
                $body,
                $services,
                static function (string $memberId) use ($body, $services): array {
                    $dryRun = (bool) ($body['dry_run'] ?? false);
                    $res = $services->shares()->revokeShare(
                        $memberId,
                        (string) ($body['share_id'] ?? $body['id'] ?? ''),
                        $dryRun
                    );
                    if (!$dryRun && empty($res['already_revoked']) && is_array($res['share'] ?? null) && ($res['share']['share_type'] ?? '') === 'member_grant') {
                        try {
                            $actor = is_string($body['_actor'] ?? null) && trim($body['_actor']) !== '' ? trim($body['_actor']) : 'rest';
                            $res['inbox_alerts_emitted'] = $services->hubCollab()->emitShareAlert(
                                'share_revoked',
                                $res['share'],
                                ['actor' => $actor, 'member_id' => $memberId, 'tier' => 'member']
                            );
                        } catch (\Throwable) {
                            // Non-fatal
                        }
                    }
                    return $res;
                }
            ),

            // --- Workspace KV / TTL Store ---
            'workspace.kv.get' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->kv()->get($memberId, (string) ($body['key'] ?? ''))
            ),

            'workspace.kv.set' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->kv()->set(
                    $memberId,
                    (string) ($body['key'] ?? ''),
                    $body['value'] ?? null,
                    isset($body['ttl_seconds']) && is_numeric($body['ttl_seconds']) ? (int) $body['ttl_seconds'] : null,
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            'workspace.kv.incr' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->kv()->incr(
                    $memberId,
                    (string) ($body['key'] ?? ''),
                    (int) ($body['delta'] ?? 1),
                    isset($body['ttl_seconds']) && is_numeric($body['ttl_seconds']) ? (int) $body['ttl_seconds'] : null,
                    (string) ($body['ttl_mode'] ?? 'fixed'),
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            'workspace.kv.delete' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->kv()->delete(
                    $memberId,
                    (string) ($body['key'] ?? ''),
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            'workspace.kv.list' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->kv()->list(
                    $memberId,
                    (string) ($body['prefix'] ?? ''),
                    (int) ($body['limit'] ?? 100)
                )
            ),

            // --- Workspace Scheduled Webhooks & Signed Webhook ---
            'workspace.schedule.create' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->schedules()->createSchedule(
                    $memberId,
                    $body,
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            'workspace.schedule.list' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->schedules()->listSchedules(
                    $memberId,
                    (string) ($body['status'] ?? '')
                )
            ),

            'workspace.schedule.delete' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->schedules()->deleteSchedule(
                    $memberId,
                    (string) ($body['schedule_id'] ?? $body['id'] ?? ''),
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            'workspace.schedule.runs' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->schedules()->listRuns(
                    $memberId,
                    (string) ($body['schedule_id'] ?? $body['id'] ?? ''),
                    (int) ($body['limit'] ?? 30)
                )
            ),

            'workspace.schedule.run_now' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->schedules()->runNow(
                    $memberId,
                    (string) ($body['schedule_id'] ?? $body['id'] ?? ''),
                    (bool) ($body['dry_run'] ?? false),
                    (bool) ($body['reset_dead_letter'] ?? false)
                )
            ),

            'workspace.schedule.replay' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->schedules()->replaySchedule(
                    $memberId,
                    (string) ($body['schedule_id'] ?? $body['id'] ?? ''),
                    (bool) ($body['run_immediately'] ?? false),
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            'workspace.webhook.send' => $this->withActiveMember(
                $body,
                $services,
                static fn(string $memberId): array => $services->schedules()->sendWebhook(
                    $memberId,
                    $body,
                    (bool) ($body['dry_run'] ?? false)
                )
            ),

            default => null,
        };
    }

    public function mapMcpTool(string $toolName, array $args, string $actor): ?array
    {
        return match ($toolName) {
            'papihost_workspace_status' => ['action' => 'workspace.status', 'payload' => $args],
            'papihost_workspace_db_list' => ['action' => 'workspace.db.list', 'payload' => $args],
            'papihost_workspace_db_create' => ['action' => 'workspace.db.create', 'payload' => $args],
            'papihost_workspace_db_drop' => ['action' => 'workspace.db.drop', 'payload' => $args],
            'papihost_workspace_db_query' => ['action' => 'workspace.db.query', 'payload' => $args],
            'papihost_workspace_db_query_readonly' => ['action' => 'workspace.db.query_readonly', 'payload' => $args],
            'papihost_workspace_db_batch' => ['action' => 'workspace.db.batch', 'payload' => $args],
            'papihost_workspace_db_info' => ['action' => 'workspace.db.info', 'payload' => $args],
            'papihost_workspace_db_backup_to_vfs' => ['action' => 'workspace.db.backup_to_vfs', 'payload' => $args],
            'papihost_workspace_mariadb_list' => ['action' => 'workspace.mariadb.list', 'payload' => $args],
            'papihost_workspace_mariadb_query' => ['action' => 'workspace.mariadb.query', 'payload' => $args],
            'papihost_workspace_mariadb_batch' => ['action' => 'workspace.mariadb.batch', 'payload' => $args],
            'papihost_workspace_vfs_list' => ['action' => 'workspace.vfs.list', 'payload' => $args],
            'papihost_workspace_vfs_changes' => ['action' => 'workspace.vfs.changes', 'payload' => $args],
            'papihost_workspace_vfs_read' => ['action' => 'workspace.vfs.read', 'payload' => $args],
            'papihost_workspace_vfs_stat' => ['action' => 'workspace.vfs.stat', 'payload' => $args],
            'papihost_workspace_vfs_stat_batch' => ['action' => 'workspace.vfs.stat_batch', 'payload' => $args],
            'papihost_workspace_vfs_write' => ['action' => 'workspace.vfs.write', 'payload' => $args],
            'papihost_workspace_vfs_write_batch' => ['action' => 'workspace.vfs.write_batch', 'payload' => $args],
            'papihost_workspace_vfs_move' => ['action' => 'workspace.vfs.move', 'payload' => $args],
            'papihost_workspace_vfs_copy' => ['action' => 'workspace.vfs.copy', 'payload' => $args],
            'papihost_workspace_vfs_search' => ['action' => 'workspace.vfs.search', 'payload' => $args],
            'papihost_workspace_vfs_presign_download' => ['action' => 'workspace.vfs.presign_download', 'payload' => $args],
            'papihost_workspace_vfs_presign_download_batch' => ['action' => 'workspace.vfs.presign_download_batch', 'payload' => $args],
            'papihost_workspace_vfs_presign_upload' => ['action' => 'workspace.vfs.presign_upload', 'payload' => $args],
            'papihost_workspace_vfs_presign_upload_batch' => ['action' => 'workspace.vfs.presign_upload_batch', 'payload' => $args],
            'papihost_workspace_vfs_delete' => ['action' => 'workspace.vfs.delete', 'payload' => $args],
            'papihost_workspace_vfs_export' => ['action' => 'workspace.vfs.export', 'payload' => $args],
            'papihost_workspace_vfs_import' => ['action' => 'workspace.vfs.import', 'payload' => $args],
            'papihost_workspace_share_create' => ['action' => 'workspace.share.create', 'payload' => array_merge($args, ['_actor' => $actor])],
            'papihost_workspace_share_list' => ['action' => 'workspace.share.list', 'payload' => $args],
            'papihost_workspace_share_revoke' => ['action' => 'workspace.share.revoke', 'payload' => $args],
            'papihost_workspace_kv_get' => ['action' => 'workspace.kv.get', 'payload' => $args],
            'papihost_workspace_kv_set' => ['action' => 'workspace.kv.set', 'payload' => $args],
            'papihost_workspace_kv_incr' => ['action' => 'workspace.kv.incr', 'payload' => $args],
            'papihost_workspace_kv_delete' => ['action' => 'workspace.kv.delete', 'payload' => $args],
            'papihost_workspace_kv_list' => ['action' => 'workspace.kv.list', 'payload' => $args],
            'papihost_workspace_schedule_create' => ['action' => 'workspace.schedule.create', 'payload' => $args],
            'papihost_workspace_schedule_list' => ['action' => 'workspace.schedule.list', 'payload' => $args],
            'papihost_workspace_schedule_delete' => ['action' => 'workspace.schedule.delete', 'payload' => $args],
            'papihost_workspace_schedule_runs' => ['action' => 'workspace.schedule.runs', 'payload' => $args],
            'papihost_workspace_schedule_run_now' => ['action' => 'workspace.schedule.run_now', 'payload' => $args],
            'papihost_workspace_schedule_replay' => ['action' => 'workspace.schedule.replay', 'payload' => $args],
            'papihost_workspace_webhook_send' => ['action' => 'workspace.webhook.send', 'payload' => $args],
            default => null,
        };
    }

    public function mcpToolSpecs(): array
    {
        $memberIdProp = [
            'type' => 'string',
            'description' => 'Target member ID (optional when authenticated with a member-scoped token, which is automatically pinned; required for admin tokens).',
        ];

        return [
            ToolSpec::def('papihost_workspace_status', 'Inspect storage usage, upload limits, databases, and VFS summary for a member workspace.', [
                'member_id' => $memberIdProp,
            ]),
            ToolSpec::def('papihost_workspace_db_list', 'List SQLite databases inside a member workspace.', [
                'member_id' => $memberIdProp,
            ]),
            ToolSpec::def('papihost_workspace_db_create', 'Create a named SQLite database inside a member workspace.', [
                'member_id' => $memberIdProp,
                'db_name' => ['type' => 'string'],
            ], ['db_name']),
            ToolSpec::def('papihost_workspace_db_drop', 'Drop a named SQLite database inside a member workspace.', [
                'member_id' => $memberIdProp,
                'db_name' => ['type' => 'string'],
            ], ['db_name']),
            ToolSpec::def('papihost_workspace_db_query', 'List tables, describe schema, or run parameterized SQL on a member SQLite database.', [
                'member_id' => $memberIdProp,
                'db_name' => ['type' => 'string'],
                'mode' => ['type' => 'string', 'enum' => ['tables', 'describe', 'query']],
                'table' => ['type' => 'string'],
                'sql' => ['type' => 'string'],
                'params' => ['type' => 'array'],
                'max_rows' => ['type' => 'integer'],
                'auto_create' => ['type' => 'boolean'],
                'read_only' => ['type' => 'boolean'],
                'dry_run' => ['type' => 'boolean'],
            ]),
            ToolSpec::def('papihost_workspace_db_query_readonly', 'Execute a driver-enforced read-only SQLite query (PRAGMA query_only=ON) inside a member workspace.', [
                'member_id' => $memberIdProp,
                'db_name' => ['type' => 'string'],
                'sql' => ['type' => 'string'],
                'params' => ['type' => 'array'],
                'max_rows' => ['type' => 'integer'],
            ], ['sql']),
            ToolSpec::def('papihost_workspace_db_batch', 'Execute up to 250 parameterized SQLite statements atomically inside a single BEGIN IMMEDIATE transaction with optional auto_create, read_only, and dry_run.', [
                'member_id' => $memberIdProp,
                'db_name' => ['type' => 'string'],
                'statements' => ['type' => 'array', 'items' => ['type' => 'object']],
                'auto_create' => ['type' => 'boolean'],
                'read_only' => ['type' => 'boolean'],
                'dry_run' => ['type' => 'boolean'],
            ], ['statements']),
            ToolSpec::def('papihost_workspace_db_info', 'Return SQLite version, file size, page stats, journal mode, table row counts, and FTS5 availability for a workspace database.', [
                'member_id' => $memberIdProp,
                'db_name' => ['type' => 'string'],
            ]),
            ToolSpec::def('papihost_workspace_db_backup_to_vfs', 'Snapshot a member SQLite database directly into the member ZIP VFS with SHA-256 digest and optional dry_run.', [
                'member_id' => $memberIdProp,
                'db_name' => ['type' => 'string'],
                'vfs_path' => ['type' => 'string'],
                'dry_run' => ['type' => 'boolean'],
            ]),
            ToolSpec::def('papihost_workspace_mariadb_list', 'List MariaDB databases granted to a member workspace.', [
                'member_id' => $memberIdProp,
            ]),
            ToolSpec::def('papihost_workspace_mariadb_query', 'List tables, describe schema, or run a grant-scoped parameterized SQL query against a MariaDB database assigned to a member workspace.', [
                'member_id' => $memberIdProp,
                'alias' => ['type' => 'string'],
                'mode' => ['type' => 'string', 'enum' => ['tables', 'describe', 'query']],
                'table' => ['type' => 'string'],
                'sql' => ['type' => 'string'],
                'params' => ['type' => 'array'],
                'max_rows' => ['type' => 'integer'],
            ], ['alias']),
            ToolSpec::def('papihost_workspace_mariadb_batch', 'Execute up to 250 parameterized MariaDB statements atomically in a single transaction against a granted workspace alias.', [
                'member_id' => $memberIdProp,
                'alias' => ['type' => 'string'],
                'statements' => ['type' => 'array', 'items' => ['type' => 'object']],
                'read_only' => ['type' => 'boolean'],
                'dry_run' => ['type' => 'boolean'],
            ], ['alias', 'statements']),
            ToolSpec::def('papihost_workspace_vfs_list', 'List files stored inside a member ZIP virtual filesystem (or a cross-member granted prefix via owner_member_id).', [
                'member_id' => $memberIdProp,
                'owner_member_id' => ['type' => 'string', 'description' => 'Optional owning member ID when reading via an active cross-member VFS prefix grant.'],
                'prefix' => ['type' => 'string'],
                'search' => ['type' => 'string'],
            ]),
            ToolSpec::def('papihost_workspace_vfs_changes', 'Return an incremental cursor-paginated VFS change feed (SHA-256, size, mime_type, mtime, expires_at, and soft-delete tombstones) since since_cursor or updated_since.', [
                'member_id' => $memberIdProp,
                'owner_member_id' => ['type' => 'string', 'description' => 'Optional owning member ID when syncing a cross-member granted prefix.'],
                'since_cursor' => ['type' => 'string', 'description' => 'Opaque monotonic change cursor from the previous sync page (e.g. "seq:42").'],
                'updated_since' => ['type' => 'string', 'description' => 'Optional ISO-8601 UTC timestamp floor for changes.'],
                'prefix' => ['type' => 'string', 'description' => 'Optional VFS directory prefix filter.'],
                'include_deleted' => ['type' => 'boolean', 'description' => 'Include soft-delete tombstones in the change feed (default true).'],
                'limit' => ['type' => 'integer', 'description' => 'Page size between 1 and 200 (default 100).'],
            ]),
            ToolSpec::def('papihost_workspace_vfs_read', 'Read a file from a member ZIP virtual filesystem (or a cross-member granted prefix via owner_member_id).', [
                'member_id' => $memberIdProp,
                'owner_member_id' => ['type' => 'string', 'description' => 'Optional owning member ID when reading via an active cross-member VFS prefix grant.'],
                'path' => ['type' => 'string'],
            ], ['path']),
            ToolSpec::def('papihost_workspace_vfs_stat', 'Return O(1) metadata (size, sha256 ETag, mime_type, mtime, expires_at) for a file inside workspace.zip.', [
                'member_id' => $memberIdProp,
                'owner_member_id' => ['type' => 'string', 'description' => 'Optional owning member ID when statting via an active cross-member VFS prefix grant.'],
                'path' => ['type' => 'string'],
            ], ['path']),
            ToolSpec::def('papihost_workspace_vfs_stat_batch', 'Return O(1) metadata (exists, size, sha256 ETag, mime_type, mtime, expires_at) for 1 to 50 VFS paths in a single lock/open round-trip.', [
                'member_id' => $memberIdProp,
                'owner_member_id' => ['type' => 'string', 'description' => 'Optional owning member ID when statting via an active cross-member VFS prefix grant.'],
                'paths' => [
                    'type' => 'array',
                    'description' => 'List of 1 to 50 virtual file paths to inspect.',
                    'items' => ['type' => 'string'],
                ],
            ], ['paths']),
            ToolSpec::def('papihost_workspace_vfs_write', 'Write or update a file inside a member ZIP virtual filesystem.', [
                'member_id' => $memberIdProp,
                'path' => ['type' => 'string'],
                'content' => ['type' => 'string'],
                'encoding' => ['type' => 'string', 'enum' => ['utf-8', 'base64']],
                'if_match' => ['type' => 'string'],
                'overwrite' => ['type' => 'boolean'],
                'ttl_seconds' => ['type' => 'integer'],
                'dry_run' => ['type' => 'boolean'],
            ], ['path', 'content']),
            ToolSpec::def('papihost_workspace_vfs_write_batch', 'Atomically write or update up to 100 files inside a member ZIP virtual filesystem in a single ZipArchive flush with dry_run, overwrite, if_match, and ttl_seconds support.', [
                'member_id' => $memberIdProp,
                'files' => [
                    'type' => 'array',
                    'description' => 'Array of { path, content, encoding?, if_match?, overwrite?, ttl_seconds? } file entries to commit atomically.',
                    'items' => [
                        'type' => 'object',
                        'properties' => [
                            'path' => ['type' => 'string'],
                            'content' => ['type' => 'string'],
                            'encoding' => ['type' => 'string', 'enum' => ['utf-8', 'base64']],
                            'if_match' => ['type' => 'string'],
                            'overwrite' => ['type' => 'boolean'],
                            'ttl_seconds' => ['type' => 'integer'],
                        ],
                        'required' => ['path', 'content'],
                    ],
                ],
                'overwrite' => ['type' => 'boolean', 'description' => 'Default overwrite behavior for batch entries (default true).'],
                'ttl_seconds' => ['type' => 'integer', 'description' => 'Default expiration TTL in seconds (1-31536000) for batch entries.'],
                'dry_run' => ['type' => 'boolean', 'description' => 'Validate all paths, quotas, overwrite flags, and if_match ETags without writing workspace.zip.'],
            ], ['files']),
            ToolSpec::def('papihost_workspace_vfs_move', 'Atomically move or rename a file inside workspace.zip with overwrite and dry_run support.', [
                'member_id' => $memberIdProp,
                'from_path' => ['type' => 'string'],
                'to_path' => ['type' => 'string'],
                'overwrite' => ['type' => 'boolean'],
                'dry_run' => ['type' => 'boolean'],
            ], ['from_path', 'to_path']),
            ToolSpec::def('papihost_workspace_vfs_copy', 'Atomically copy a file server-side inside workspace.zip with quota enforcement, active-extension checks, optional ttl_seconds, if_match ETag guard, overwrite, and dry_run.', [
                'member_id' => $memberIdProp,
                'source_path' => ['type' => 'string', 'description' => 'Existing source virtual path inside workspace.zip.'],
                'dest_path' => ['type' => 'string', 'description' => 'Target virtual path inside workspace.zip.'],
                'overwrite' => ['type' => 'boolean', 'description' => 'Allow replacing an existing file at dest_path (default true).'],
                'if_match' => ['type' => 'string', 'description' => 'Optional SHA-256 ETag precondition checked against existing dest_path.'],
                'ttl_seconds' => ['type' => 'integer', 'description' => 'Optional expiration TTL in seconds (1-31536000) for the copied file.'],
                'dry_run' => ['type' => 'boolean', 'description' => 'Validate paths, quota headroom, overwrite, and if_match without modifying workspace.zip.'],
            ], ['source_path', 'dest_path']),
            ToolSpec::def('papihost_workspace_vfs_search', 'Search UTF-8 text files inside workspace.zip by substring or regex with line snippets.', [
                'member_id' => $memberIdProp,
                'query' => ['type' => 'string'],
                'prefix' => ['type' => 'string'],
                'is_regex' => ['type' => 'boolean'],
                'case_sensitive' => ['type' => 'boolean'],
                'max_results' => ['type' => 'integer'],
            ], ['query']),
            ToolSpec::def('papihost_workspace_vfs_presign_download', 'Generate a short-lived HMAC-SHA256 presigned download URL for a file inside workspace.zip with optional safe inline preview headers (PNG/JPEG/WEBP/PDF only).', [
                'member_id' => $memberIdProp,
                'owner_member_id' => ['type' => 'string', 'description' => 'Optional owning member ID when presigning via an active cross-member VFS prefix grant.'],
                'path' => ['type' => 'string'],
                'expires_in_seconds' => ['type' => 'integer'],
                'disposition' => ['type' => 'string', 'enum' => ['attachment', 'inline'], 'description' => 'Safe inline preview headers are allowlisted strictly for PNG, JPEG, WEBP, and PDF; all other types default to attachment.'],
            ], ['path']),
            ToolSpec::def('papihost_workspace_vfs_presign_download_batch', 'Generate 1 to 50 short-lived HMAC-SHA256 presigned download URLs in a single round-trip with per-entry status isolation and optional safe inline preview headers.', [
                'member_id' => $memberIdProp,
                'owner_member_id' => ['type' => 'string', 'description' => 'Optional owning member ID when presigning via an active cross-member VFS prefix grant.'],
                'entries' => [
                    'type' => 'array',
                    'description' => 'Array of 1 to 50 { path, expires_in_seconds?, disposition? } objects (bare path strings also accepted).',
                    'items' => [
                        'type' => 'object',
                        'properties' => [
                            'path' => ['type' => 'string'],
                            'expires_in_seconds' => ['type' => 'integer'],
                            'disposition' => ['type' => 'string', 'enum' => ['attachment', 'inline']],
                        ],
                        'required' => ['path'],
                    ],
                ],
                'expires_in_seconds' => ['type' => 'integer', 'description' => 'Default signature TTL in seconds (30-86400, default 900).'],
                'disposition' => ['type' => 'string', 'enum' => ['attachment', 'inline'], 'description' => 'Default disposition (safe inline allowed only for PNG, JPEG, WEBP, PDF).'],
            ], ['entries']),
            ToolSpec::def('papihost_workspace_vfs_presign_upload', 'Generate a short-lived HMAC-SHA256 presigned streaming binary upload URL (PUT/POST /workspace/{member_id}/upload) with magic-byte validation, active-content blocking, mid-stream quota enforcement, and optional SHA-256 verification.', [
                'member_id' => $memberIdProp,
                'path' => ['type' => 'string', 'description' => 'Target virtual file path inside workspace.zip (active web/executable extensions are rejected).'],
                'expires_in_seconds' => ['type' => 'integer', 'description' => 'Signature validity in seconds (30 to 86400, default 900).'],
                'max_bytes' => ['type' => 'integer', 'description' => 'Optional maximum allowed upload size in bytes (capped by host max_single_file_bytes).'],
                'expected_sha256' => ['type' => 'string', 'description' => 'Optional 64-character lowercase hex SHA-256 digest enforced before atomic commit.'],
                'overwrite' => ['type' => 'boolean', 'description' => 'Allow replacing an existing file at path (default true).'],
            ], ['path']),
            ToolSpec::def('papihost_workspace_vfs_presign_upload_batch', 'Generate 1 to 50 short-lived HMAC-SHA256 presigned streaming binary upload URLs in a single round-trip with per-entry extension/quota validation.', [
                'member_id' => $memberIdProp,
                'entries' => [
                    'type' => 'array',
                    'description' => 'Array of 1 to 50 { path, expires_in_seconds?, max_bytes?, expected_sha256?, overwrite? } objects (bare path strings also accepted).',
                    'items' => [
                        'type' => 'object',
                        'properties' => [
                            'path' => ['type' => 'string'],
                            'expires_in_seconds' => ['type' => 'integer'],
                            'max_bytes' => ['type' => 'integer'],
                            'expected_sha256' => ['type' => 'string'],
                            'overwrite' => ['type' => 'boolean'],
                        ],
                        'required' => ['path'],
                    ],
                ],
                'expires_in_seconds' => ['type' => 'integer', 'description' => 'Default signature TTL in seconds (30-86400, default 900).'],
                'max_bytes' => ['type' => 'integer', 'description' => 'Default maximum upload size in bytes per entry.'],
                'overwrite' => ['type' => 'boolean', 'description' => 'Default overwrite behavior (default true).'],
            ], ['entries']),
            ToolSpec::def('papihost_workspace_vfs_delete', 'Delete a file or prefix inside a member ZIP virtual filesystem.', [
                'member_id' => $memberIdProp,
                'path' => ['type' => 'string'],
                'recursive' => ['type' => 'boolean'],
                'dry_run' => ['type' => 'boolean'],
            ], ['path']),
            ToolSpec::def('papihost_workspace_vfs_export', 'Export a member ZIP virtual filesystem as base64.', [
                'member_id' => $memberIdProp,
            ]),
            ToolSpec::def('papihost_workspace_vfs_import', 'Import a base64 ZIP archive into a member virtual filesystem.', [
                'member_id' => $memberIdProp,
                'zip_base64' => ['type' => 'string'],
                'mode' => ['type' => 'string', 'enum' => ['replace', 'merge']],
            ], ['zip_base64']),
            ToolSpec::def('papihost_workspace_share_create', 'Create a revocable HMAC-SHA256 external share link (with optional max_downloads and safe inline preview) or a scoped read-only cross-member VFS prefix grant.', [
                'member_id' => $memberIdProp,
                'path_or_prefix' => ['type' => 'string', 'description' => 'Single VFS file path (for external link shares) or directory/file prefix (for cross-member read grants).'],
                'target_member_id' => ['type' => 'string', 'description' => 'Optional active member ID to grant read-only prefix access; omit to mint an external revocable HMAC link.'],
                'expires_in_seconds' => ['type' => 'integer', 'description' => 'Share lifetime in seconds (30 to 2592000; default 3600 for links, 86400 for member grants).'],
                'max_downloads' => ['type' => 'integer', 'description' => 'Optional atomic download cap (1 to 100000) for external link shares.'],
                'disposition' => ['type' => 'string', 'enum' => ['attachment', 'inline'], 'description' => 'Download disposition for external link shares (inline allowlisted strictly for PNG, JPEG, WEBP, PDF).'],
                'label' => ['type' => 'string', 'description' => 'Optional human-readable label (max 120 chars).'],
                'dry_run' => ['type' => 'boolean', 'description' => 'Validate target and preview share metadata without persisting.'],
            ], ['path_or_prefix']),
            ToolSpec::def('papihost_workspace_share_list', 'List revocable external share links owned by this member and/or cross-member VFS read grants owned or received.', [
                'member_id' => $memberIdProp,
                'scope' => ['type' => 'string', 'enum' => ['owned', 'received', 'all'], 'description' => 'Filter by owned shares, received cross-member grants, or all (default all).'],
                'status' => ['type' => 'string', 'enum' => ['active', 'all'], 'description' => 'Show only active shares or include revoked/expired/exhausted history (default active).'],
                'limit' => ['type' => 'integer', 'description' => 'Maximum records returned (1 to 200, default 100).'],
            ]),
            ToolSpec::def('papihost_workspace_share_revoke', 'Immediately revoke an owned revocable share link or cross-member VFS prefix read grant by share_id.', [
                'member_id' => $memberIdProp,
                'share_id' => ['type' => 'string', 'description' => 'Share identifier (shr_...) to revoke immediately.'],
                'dry_run' => ['type' => 'boolean', 'description' => 'Preview share revocation without modifying state.'],
            ], ['share_id']),
            ToolSpec::def('papihost_workspace_kv_get', 'Read a key and TTL metadata from the member SQLite KV store.', [
                'member_id' => $memberIdProp,
                'key' => ['type' => 'string'],
            ], ['key']),
            ToolSpec::def('papihost_workspace_kv_set', 'Store a JSON value in the member SQLite KV store with optional ttl_seconds and dry_run.', [
                'member_id' => $memberIdProp,
                'key' => ['type' => 'string'],
                'value' => ['description' => 'Any JSON-serializable value.'],
                'ttl_seconds' => ['type' => 'integer'],
                'dry_run' => ['type' => 'boolean'],
            ], ['key']),
            ToolSpec::def('papihost_workspace_kv_incr', 'Atomically increment an integer counter in the member KV store with fixed or sliding TTL window.', [
                'member_id' => $memberIdProp,
                'key' => ['type' => 'string'],
                'delta' => ['type' => 'integer'],
                'ttl_seconds' => ['type' => 'integer'],
                'ttl_mode' => ['type' => 'string', 'enum' => ['fixed', 'sliding']],
                'dry_run' => ['type' => 'boolean'],
            ], ['key']),
            ToolSpec::def('papihost_workspace_kv_delete', 'Delete a key from the member SQLite KV store with optional dry_run.', [
                'member_id' => $memberIdProp,
                'key' => ['type' => 'string'],
                'dry_run' => ['type' => 'boolean'],
            ], ['key']),
            ToolSpec::def('papihost_workspace_kv_list', 'List active non-expired keys in the member SQLite KV store with optional prefix filter.', [
                'member_id' => $memberIdProp,
                'prefix' => ['type' => 'string'],
                'limit' => ['type' => 'integer'],
            ]),
            ToolSpec::def('papihost_workspace_schedule_create', 'Create a recurring HTTPS scheduled webhook (interval_seconds) with optional idempotency_key deduplication, HMAC signing_secret, max_retries dead-letter threshold, and dry_run.', [
                'member_id' => $memberIdProp,
                'name' => ['type' => 'string'],
                'url' => ['type' => 'string'],
                'method' => ['type' => 'string', 'enum' => ['POST', 'PUT', 'PATCH', 'GET']],
                'cron_expr' => ['type' => 'string'],
                'interval_seconds' => ['type' => 'integer'],
                'payload' => ['type' => 'object'],
                'headers' => ['type' => 'object'],
                'signing_secret' => ['type' => 'string'],
                'idempotency_key' => ['type' => 'string', 'description' => 'Optional unique key per member (1-128 chars) to deduplicate retried create calls.'],
                'enabled' => ['type' => 'boolean'],
                'max_retries' => ['type' => 'integer', 'description' => 'Consecutive failure threshold (0-10, default 3) before transitioning to dead_letter.'],
                'dry_run' => ['type' => 'boolean'],
            ], ['url']),
            ToolSpec::def('papihost_workspace_schedule_list', 'List scheduled webhooks configured for a member workspace with optional status filter (all, active, paused, dead_letter) and status counts.', [
                'member_id' => $memberIdProp,
                'status' => ['type' => 'string', 'enum' => ['all', 'active', 'paused', 'dead_letter']],
            ]),
            ToolSpec::def('papihost_workspace_schedule_delete', 'Delete a scheduled webhook and its run history with optional dry_run.', [
                'member_id' => $memberIdProp,
                'schedule_id' => ['type' => 'string'],
                'dry_run' => ['type' => 'boolean'],
            ], ['schedule_id']),
            ToolSpec::def('papihost_workspace_schedule_runs', 'Inspect recent execution logs (status, HTTP code, attempts, duration) for a scheduled webhook.', [
                'member_id' => $memberIdProp,
                'schedule_id' => ['type' => 'string'],
                'limit' => ['type' => 'integer'],
            ], ['schedule_id']),
            ToolSpec::def('papihost_workspace_schedule_run_now', 'Execute a scheduled webhook immediately on demand with optional reset_dead_letter and dry_run.', [
                'member_id' => $memberIdProp,
                'schedule_id' => ['type' => 'string'],
                'reset_dead_letter' => ['type' => 'boolean', 'description' => 'When true, clears dead_letter status and resets attempts to 0 before executing.'],
                'dry_run' => ['type' => 'boolean'],
            ], ['schedule_id']),
            ToolSpec::def('papihost_workspace_schedule_replay', 'Reset a dead_letter (or paused) scheduled webhook back to active with attempts=0 while preserving schedule ID and run history, with optional run_immediately and dry_run.', [
                'member_id' => $memberIdProp,
                'schedule_id' => ['type' => 'string'],
                'run_immediately' => ['type' => 'boolean', 'description' => 'When true, also dispatches the webhook immediately after resetting dead_letter state.'],
                'dry_run' => ['type' => 'boolean'],
            ], ['schedule_id']),
            ToolSpec::def('papihost_workspace_webhook_send', 'Send a one-off HTTPS webhook with SSRF outbound-IP protection, optional HMAC-SHA256 signing_secret, and dry_run.', [
                'member_id' => $memberIdProp,
                'url' => ['type' => 'string'],
                'method' => ['type' => 'string', 'enum' => ['POST', 'PUT', 'PATCH', 'GET']],
                'payload' => ['type' => 'object'],
                'headers' => ['type' => 'object'],
                'signing_secret' => ['type' => 'string'],
                'dry_run' => ['type' => 'boolean'],
            ], ['url']),
        ];
    }

    /**
     * Verifies an active member and invokes a workspace operation with resolved member ID and quota.
     * Enforces that member_id is present (auto-pinned for member tokens by McpServer; required for admin tokens).
     *
     * @param array<string, mixed> $body
     * @param callable(string, int, WorkspaceManager): array<string, mixed> $handler
     * @return array<string, mixed>
     */
    private function withActiveMember(array $body, ServiceContainer $services, callable $handler): array
    {
        $memberId = trim((string) ($body['member_id'] ?? ''));
        if ($memberId === '') {
            throw new \InvalidArgumentException('Missing required "member_id" argument (required when using an admin token).');
        }
        $member = $services->members()->assertActiveMember($memberId);
        return $handler((string) $member['id'], (int) $member['quota_bytes'], $services->workspaces());
    }

    /**
     * Resolves whether a read-only VFS call targets the caller's own workspace or an active
     * cross-member read grant via `owner_member_id`, enforcing prefix-level access control.
     *
     * @param array<string, mixed> $body
     * @param array<int, mixed>|null $batchPaths
     * @return array{target_member_id: string, target_quota: int, is_cross_member: bool}
     */
    private function resolveReadableTarget(
        array $body,
        ServiceContainer $services,
        string $requestingMemberId,
        int $requestingQuota,
        ?string $singlePath = null,
        ?array $batchPaths = null,
        ?string $prefix = null
    ): array {
        $ownerRaw = strtolower(trim((string) ($body['owner_member_id'] ?? '')));
        $requester = strtolower(trim($requestingMemberId));
        if ($ownerRaw === '' || $ownerRaw === $requester) {
            return [
                'target_member_id' => $requestingMemberId,
                'target_quota' => $requestingQuota,
                'is_cross_member' => false,
            ];
        }

        $owner = $services->members()->assertActiveMember($ownerRaw);
        $ownerId = (string) $owner['id'];
        $ownerQuota = (int) $owner['quota_bytes'];
        $shares = $services->shares();

        if ($singlePath !== null) {
            $shares->assertCrossMemberReadAllowed($ownerId, $requester, $singlePath);
        } elseif ($batchPaths !== null) {
            if (count($batchPaths) === 0) {
                throw new McpException(McpException::VALIDATION_ERROR, 'At least one VFS path is required.');
            }
            foreach ($batchPaths as $entry) {
                $candidate = is_string($entry)
                    ? $entry
                    : (is_array($entry) && is_string($entry['path'] ?? null) ? $entry['path'] : '');
                if (trim($candidate) === '') {
                    throw new McpException(McpException::VALIDATION_ERROR, 'Batch entry is missing a valid VFS path.');
                }
                $shares->assertCrossMemberReadAllowed($ownerId, $requester, $candidate);
            }
        } else {
            $cleanPrefix = trim(str_replace('\\', '/', (string) ($prefix ?? '')), '/');
            if ($cleanPrefix === '') {
                throw new McpException(
                    McpException::PERMISSION_DENIED,
                    'Cross-member VFS listing or sync requires a "prefix" covered by an active read grant from owner_member_id.',
                    ['owner_member_id' => $ownerId],
                    403
                );
            }
            $shares->assertCrossMemberReadAllowed($ownerId, $requester, $cleanPrefix);
        }

        return [
            'target_member_id' => $ownerId,
            'target_quota' => $ownerQuota,
            'is_cross_member' => true,
        ];
    }
}
