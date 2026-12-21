# PapiHost PHP Shared Hosting Agent (`php-src`)

Lightweight, zero-dependency PHP 8.1+ management agent designed for standard shared hosting (cPanel, Plesk, OVH, Hostinger, o2switch, IONOS, SiteGround) with strict **DocumentRoot isolation**.

## Directory Structure

```text
php-src/
├── public/                    # <-- Set as web server DocumentRoot (ONLY public files)
│   ├── .htaccess              # Apache header forwarding, security headers & /api/<action> routing
│   ├── api.php                # Minimal signed REST API front controller
│   └── index.php              # Minimal locked-down status page
├── config/                    # Confidential (outside public/)
│   ├── .htaccess              # Defense-in-depth HTTP deny
│   ├── config.example.php     # Configuration template
│   └── config.php             # Live secrets & credentials (generated or copied on server)
├── src/                       # Core PSR-4 classes (outside public/)
│   ├── Application.php        # Request kernel & action router
│   ├── DatabaseManager.php    # Parameterized PDO inspector & query runner
│   ├── Deployer.php           # Atomic bundle deploy, full-project ZIP upgrades & rollback
│   ├── FileManager.php        # Confined file CRUD, atomic writes & search
│   ├── MailService.php        # Outbound PHP mail() & optional SMTP relay with guardrails
│   ├── MemberManager.php      # SQLite-backed member registry & quota management
│   ├── Security.php           # HMAC-SHA256 auth, nonce replay guard & path confinement
│   ├── SystemInspector.php    # Runtime telemetry, log tailing & allowlisted cron runner
│   └── WorkspaceManager.php   # Isolated per-member SQLite DBs & ZIP archive VFS
├── bin/                       # CLI-only utilities (outside public/)
│   └── cron.php               # Scheduled CLI crontab runner
├── storage/                   # Confidential runtime state (outside public/)
│   ├── .htaccess              # Defense-in-depth HTTP deny
│   ├── data/                  # Nonces, rate limits, audit log, mail logs & members.sqlite
│   ├── backups/               # Pre-write and pre-deploy rollback snapshots
│   └── workspaces/            # Per-member isolated SQLite databases & workspace.zip VFS
└── bootstrap.php              # PSR-4 autoloader & config loader (outside public/)
```

## Requirements

- PHP 8.1 or newer
- Standard extensions: `json`, `openssl`, `pdo_sqlite` (or `pdo_mysql`), and `zip` (`ZipArchive` for full-project ZIP upgrades and member virtual filesystems)
- Apache (`public/.htaccess` included) or Nginx/LiteSpeed

## Quick Installation

1. Upload the `php-src/` bundle **outside** your existing public web directory (for example `/home/youruser/papihost/`).
2. Point your domain or management subdomain's **DocumentRoot** to `/home/youruser/papihost/public` (in cPanel Domains, Plesk Hosting Settings, or Nginx `root`).
3. Copy `config/config.example.php` to `config/config.php` (or use the PapiHost dashboard's pre-configured ZIP download, which places `config/config.php` outside `public/`).
4. Set `site_root` in `config/config.php` to the directory PapiHost should manage (for example `dirname($baseDir) . '/public_html'` for your sibling website folder, or `$baseDir . '/site'` for an isolated directory).
5. Verify HTTPS access to `https://agent.your-domain.example/index.php`.
6. Register `https://agent.your-domain.example/api.php` in the PapiHost **Hosts** panel and click **Test Health**.

## CLI Cron Usage

Because `bin/cron.php` sits outside `public/` and enforces `PHP_SAPI === 'cli'`, invoke scheduled jobs from your hosting panel's crontab:

```bash
php /home/youruser/papihost/bin/cron.php <job_id>
```

For remote authenticated execution over HTTPS, send a signed request to `/api.php?action=cron.run`.

## Security Architecture

- **DocumentRoot Isolation**: Only `public/index.php`, `public/api.php`, and `public/.htaccess` reside in `public/`. All confidential files (`config/config.php`, `storage/`, `src/`, `bin/`, `bootstrap.php`) live outside the document root, with defense-in-depth `.htaccess` deny rules in `config/` and `storage/`.
- **HMAC-SHA256 Signed Requests**: Every API call is signed over `METHOD`, `action`, `timestamp`, `nonce`, and `sha256(body)`.
- **Replay Protection**: Rejects timestamps older than 5 minutes and deduplicates nonces in `storage/data/nonces.json`.
- **Strict Path Confinement**: Resolves canonical paths via `realpath()`, blocks directory traversal and sensitive filenames (`config.php`, `.env`, `.htpasswd`), and prevents access to PapiHost's own private directories even if `site_root` is a parent folder.
- **Automatic Backups**: File edits, multi-file bundles, and full-project ZIP upgrades snapshot existing files into `storage/backups/` for one-click rollback (including cleaning up newly created files on ZIP upgrade rollback).
- **Read-Only & DB Write Guards**: Optional `read_only` and `allow_db_writes` flags protect production hosts.
