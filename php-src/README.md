# PapiHost PHP Shared Hosting Agent (`php-src`)

Lightweight, zero-dependency PHP 8.1+ management agent designed for standard shared hosting (cPanel, Plesk, OVH, Hostinger, o2switch, IONOS, SiteGround).

## Requirements

- PHP 8.1 or newer
- Standard extensions: `json`, `openssl`, `pdo_sqlite` or `pdo_mysql`
- Apache (`.htaccess` included) or Nginx/LiteSpeed

## Quick Installation

1. Upload the contents of `php-src/` to a directory on your shared hosting account (for example `public_html/papihost/`).
2. Copy `config.example.php` to `config.php`.
3. In the PapiHost dashboard (`PHP Agent` tab), generate a fresh **API Key** and **HMAC Secret** and paste them into `config.php`.
4. Set `site_root` in `config.php` to the directory PapiHost should manage (for example `dirname(__DIR__)` to manage `public_html`, or `__DIR__ . '/site'` for an isolated subdirectory).
5. Verify HTTPS access to `https://your-domain.example/papihost/index.php`.
6. Register `https://your-domain.example/papihost/api.php` in the PapiHost **Hosts** panel and click **Test Connection**.

## Security Architecture

- **HMAC-SHA256 Signed Requests**: Every API call is signed over `METHOD`, `action`, `timestamp`, `nonce`, and `sha256(body)`.
- **Replay Protection**: Rejects timestamps older than 5 minutes and deduplicates nonces in `.papihost-data/nonces.json`.
- **Strict Path Confinement**: Resolves canonical paths via `realpath()` and blocks directory traversal and sensitive files (`config.php`, `.env`, `.htpasswd`).
- **Automatic Backups**: File edits and multi-file bundle deployments snapshot existing files into `.papihost-backups/` for one-click rollback.
- **Read-Only & DB Write Guards**: Optional `read_only` and `allow_db_writes` flags protect production hosts.
