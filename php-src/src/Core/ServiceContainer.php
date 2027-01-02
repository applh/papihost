<?php
declare(strict_types=1);

namespace PapiHost\Core;

use PapiHost\AgentHubCollabManager;
use PapiHost\AgentHubManager;
use PapiHost\Cache\CacheConfig;
use PapiHost\Cache\CacheStore;
use PapiHost\CiStatusManager;
use PapiHost\DatabaseManager;
use PapiHost\Deployer;
use PapiHost\Domains\DomainManager;
use PapiHost\Domains\ReverseProxyHandler;
use PapiHost\FileManager;
use PapiHost\Forms\FormManager;
use PapiHost\GitHubRepoReader;
use PapiHost\HeartbeatManager;
use PapiHost\KvStoreManager;
use PapiHost\MailService;
use PapiHost\MariaDbManager;
use PapiHost\MemberManager;
use PapiHost\NotFoundMonitor;
use PapiHost\Plugins\PluginManager;
use PapiHost\Plugins\PluginRuntime;
use PapiHost\ScheduleManager;
use PapiHost\Security;
use PapiHost\SystemInspector;
use PapiHost\WorkspaceManager;
use PapiHost\WorkspaceShareManager;

/**
 * Lazy per-request service container for the PapiHost PHP agent kernel.
 *
 * Instantiates only the services required by the dispatched action, avoiding
 * unnecessary SQLite connections (e.g., CacheStore) and object construction
 * on lightweight actions like `health` or `domains.forms.schema`.
 */
final class ServiceContainer
{
    private readonly Security $security;
    /** @var array<string, mixed> */
    private readonly array $config;

    private ?FileManager $files = null;
    private ?Deployer $deployer = null;
    private ?DatabaseManager $database = null;
    private ?MariaDbManager $mariadb = null;
    private ?SystemInspector $system = null;
    private ?MailService $mail = null;
    private ?CacheConfig $cacheConfig = null;
    private ?CacheStore $cacheStore = null;
    private bool $cacheStoreResolved = false;
    private ?WorkspaceManager $workspaces = null;
    private ?WorkspaceShareManager $shares = null;
    private ?MemberManager $members = null;
    private ?DomainManager $domains = null;
    private ?FormManager $forms = null;
    private ?ReverseProxyHandler $reverseProxy = null;
    private ?PluginManager $plugins = null;
    private ?KvStoreManager $kv = null;
    private ?ScheduleManager $schedules = null;
    private ?AgentHubManager $hub = null;
    private ?AgentHubCollabManager $hubCollab = null;
    private ?GitHubRepoReader $githubReader = null;
    private ?CiStatusManager $ciStatus = null;
    private ?HeartbeatManager $heartbeat = null;
    private ?NotFoundMonitor $notFound = null;

    /**
     * @param array<string, mixed> $config
     */
    public function __construct(Security $security, array $config)
    {
        $this->security = $security;
        $this->config = $config;
    }

    public function security(): Security
    {
        return $this->security;
    }

    /**
     * @return array<string, mixed>
     */
    public function config(): array
    {
        return $this->config;
    }

    public function files(): FileManager
    {
        return $this->files ??= new FileManager($this->security, $this->config);
    }

    public function deployer(): Deployer
    {
        return $this->deployer ??= new Deployer($this->security, $this->files(), $this->config);
    }

    public function database(): DatabaseManager
    {
        return $this->database ??= new DatabaseManager($this->config);
    }

    public function mariadb(): MariaDbManager
    {
        return $this->mariadb ??= new MariaDbManager($this->security, $this->config);
    }

    public function system(): SystemInspector
    {
        return $this->system ??= new SystemInspector($this->security, $this->config);
    }

    public function mail(): MailService
    {
        return $this->mail ??= new MailService($this->config);
    }

    public function cacheConfig(): CacheConfig
    {
        return $this->cacheConfig ??= CacheConfig::fromArray($this->config);
    }

    public function cacheStore(): ?CacheStore
    {
        if ($this->cacheStoreResolved) {
            return $this->cacheStore;
        }
        $this->cacheStoreResolved = true;

        if (extension_loaded('pdo_sqlite') && (($this->config['cache']['enabled'] ?? true) !== false)) {
            try {
                $this->cacheStore = new CacheStore($this->cacheConfig());
            } catch (\Throwable) {
                // Non-fatal: versioned sourceHash keys prevent stale reads if cache store is unavailable
                $this->cacheStore = null;
            }
        }

        return $this->cacheStore;
    }

    public function workspaces(): WorkspaceManager
    {
        return $this->workspaces ??= new WorkspaceManager($this->security, $this->config, $this->cacheStore());
    }

    public function shares(): WorkspaceShareManager
    {
        return $this->shares ??= new WorkspaceShareManager($this->security, $this->config);
    }

    public function members(): MemberManager
    {
        return $this->members ??= new MemberManager($this->security, $this->config);
    }

    public function domains(): DomainManager
    {
        return $this->domains ??= new DomainManager(
            $this->security,
            $this->config,
            null,
            null,
            null,
            null,
            fn(): ?PluginRuntime => (($this->config['plugins']['enabled'] ?? true) !== false)
                ? $this->pluginRuntime()
                : null
        );
    }

    public function forms(): FormManager
    {
        return $this->forms ??= new FormManager($this->security, $this->config, $this->domains());
    }

    public function reverseProxy(): ReverseProxyHandler
    {
        return $this->reverseProxy ??= new ReverseProxyHandler($this->config, $this->cacheConfig());
    }

    public function plugins(): PluginManager
    {
        return $this->plugins ??= new PluginManager($this->config);
    }

    public function pluginRuntime(): PluginRuntime
    {
        return $this->plugins()->runtime();
    }

    public function kv(): KvStoreManager
    {
        return $this->kv ??= new KvStoreManager($this->security, $this->config);
    }

    public function schedules(): ScheduleManager
    {
        return $this->schedules ??= new ScheduleManager($this->security, $this->config);
    }

    public function hub(): AgentHubManager
    {
        return $this->hub ??= new AgentHubManager($this->security, $this->config, $this->mariadb());
    }

    public function hubCollab(): AgentHubCollabManager
    {
        return $this->hubCollab ??= new AgentHubCollabManager($this->hub());
    }

    public function githubReader(): GitHubRepoReader
    {
        return $this->githubReader ??= new GitHubRepoReader($this->config);
    }

    public function ciStatus(): CiStatusManager
    {
        return $this->ciStatus ??= new CiStatusManager($this->hub(), $this->config);
    }

    public function heartbeat(): HeartbeatManager
    {
        return $this->heartbeat ??= new HeartbeatManager($this->security, $this->config);
    }

    public function notFound(): NotFoundMonitor
    {
        return $this->notFound ??= new NotFoundMonitor($this->security, $this->config);
    }
}
