#!/usr/bin/env bash
# =============================================================================
# PapiHost PHP Cache — Cold MISS vs Apache Zero-PHP HIT TTFB Verification Tool
# =============================================================================
# Measures TTFB (time_starttransfer) delta between Cold PHP MISS and Warm
# Apache 2.4 static cache HIT across configured domains, verifies direct
# `/cache/public/` 404 blocking, and optionally analyzes Apache access logs.
#
# Dependencies: bash, curl, awk (no jq or bc required — IONOS SSH ready).
#
# Usage:
#   # Auto-discover domains from php-src/config/domains.cache.php (or config.php):
#   bash php-src/bin/verify_ttfb.sh --purge-local --runs=10
#
#   # Explicit domains from remote workstation:
#   bash php-src/bin/verify_ttfb.sh --domains="example.com,blog.example.com" --runs=10
#
#   # Pre-DNS cutover against server IP (RFC 5737 example):
#   bash php-src/bin/verify_ttfb.sh --domains="example.com" --resolve=203.0.113.10 --runs=8
#
#   # Analyze an Apache access log containing HIT/MISS & %D microseconds:
#   bash php-src/bin/verify_ttfb.sh --apache-log=/var/log/apache2/access.log
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PHP_SRC_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
PUBLIC_CACHE_DIR="${PHP_SRC_DIR}/public/cache/public"

SCHEME="https"
URI_PATH="/"
RUNS=10
TIMEOUT=15
DOMAINS_CSV=""
RESOLVE_IP=""
PURGE_LOCAL=0
INSECURE=0
JSON_OUTPUT=0
APACHE_LOG=""
PHP_BIN="${PHP_BIN:-}"

usage() {
  cat <<'EOF'
PapiHost PHP Cache — Cold MISS vs Apache HIT TTFB Verification Script

Usage:
  bash php-src/bin/verify_ttfb.sh [OPTIONS] [domain1 domain2 ...]

Options:
  --domains=LIST         Comma-separated domains (default: auto-discover from config)
  --scheme=https|http    Request scheme (default: https)
  --path=/               URI path to probe on each domain (default: /)
  --runs=N               Number of warm Apache HIT requests per domain (default: 10)
  --timeout=SEC          Per-request curl timeout in seconds (default: 15)
  --purge-local          Purge local public/cache/public/<domain>/<file> before Cold MISS
  --public-cache-dir=DIR Override local public/cache/public directory path
  --resolve=IP           Force curl --resolve <domain>:<port>:<IP> (pre-DNS testing)
  --insecure             Pass -k to curl (staging self-signed certificates)
  --json                 Emit machine-readable JSON output
  --apache-log=FILE      Analyze an Apache access log for HIT/MISS & latency (%D) stats
  -h, --help             Show this help message

Recommended Apache CustomLog format for --apache-log latency analysis:
  LogFormat "%h %v %u %t \"%r\" %>s %b %{X-PapiHost-Cache}o %D" papihost_cache
EOF
}

POSITIONAL_DOMAINS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --domains=*)
      DOMAINS_CSV="${1#*=}"
      shift
      ;;
    --scheme=*)
      SCHEME="${1#*=}"
      shift
      ;;
    --path=*)
      URI_PATH="${1#*=}"
      shift
      ;;
    --runs=*)
      RUNS="${1#*=}"
      shift
      ;;
    --timeout=*)
      TIMEOUT="${1#*=}"
      shift
      ;;
    --purge-local)
      PURGE_LOCAL=1
      shift
      ;;
    --public-cache-dir=*)
      PUBLIC_CACHE_DIR="${1#*=}"
      shift
      ;;
    --resolve=*)
      RESOLVE_IP="${1#*=}"
      shift
      ;;
    --insecure)
      INSECURE=1
      shift
      ;;
    --json)
      JSON_OUTPUT=1
      shift
      ;;
    --apache-log=*)
      APACHE_LOG="${1#*=}"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
    *)
      POSITIONAL_DOMAINS+=("$1")
      shift
      ;;
  esac
done

# -----------------------------------------------------------------------------
# Mode B: Apache Access Log Analyzer (--apache-log=FILE)
# -----------------------------------------------------------------------------
if [[ -n "${APACHE_LOG}" ]]; then
  if [[ ! -f "${APACHE_LOG}" || ! -r "${APACHE_LOG}" ]]; then
    echo "Error: Apache log file not found or unreadable: ${APACHE_LOG}" >&2
    exit 1
  fi

  awk -v json_out="${JSON_OUTPUT}" '
    function pct(arr, n, p,    idx) {
      if (n <= 0) return 0.0
      idx = int((p / 100.0) * (n - 1) + 0.5) + 1
      if (idx < 1) idx = 1
      if (idx > n) idx = n
      return arr[idx]
    }
    function sort_arr(arr, n,    i, j, tmp) {
      for (i = 2; i <= n; i++) {
        tmp = arr[i]
        j = i - 1
        while (j >= 1 && arr[j] > tmp) {
          arr[j + 1] = arr[j]
          j--
        }
        arr[j + 1] = tmp
      }
    }
    {
      total_lines++
      status = ""
      # Match standard Apache HIT/MISS token emitted via %{X-PapiHost-Cache}o
      if ($0 ~ /(^|[[:space:]])HIT([[:space:]]|$)/) {
        status = "HIT"
      } else if ($0 ~ /(^|[[:space:]])MISS([[:space:]]|$)/) {
        status = "MISS"
      }
      if (status == "") next

      # Last numeric field is treated as Apache %D (microseconds) if present
      us = -1
      if ($NF ~ /^[0-9]+$/) {
        us = $NF + 0
      }

      if (status == "HIT") {
        hit_cnt++
        if (us >= 0) {
          hit_lat_n++
          hit_lat[hit_lat_n] = us / 1000.0
          hit_sum += us / 1000.0
        }
      } else if (status == "MISS") {
        miss_cnt++
        if (us >= 0) {
          miss_lat_n++
          miss_lat[miss_lat_n] = us / 1000.0
          miss_sum += us / 1000.0
        }
      }
    }
    END {
      classified = hit_cnt + miss_cnt
      hit_ratio = (classified > 0) ? (hit_cnt * 100.0 / classified) : 0.0

      sort_arr(hit_lat, hit_lat_n)
      sort_arr(miss_lat, miss_lat_n)

      hit_p50 = pct(hit_lat, hit_lat_n, 50)
      hit_p95 = pct(hit_lat, hit_lat_n, 95)
      hit_mean = (hit_lat_n > 0) ? (hit_sum / hit_lat_n) : 0.0

      miss_p50 = pct(miss_lat, miss_lat_n, 50)
      miss_p95 = pct(miss_lat, miss_lat_n, 95)
      miss_mean = (miss_lat_n > 0) ? (miss_sum / miss_lat_n) : 0.0

      delta_p50 = miss_p50 - hit_p50
      speedup = (hit_p50 > 0) ? (miss_p50 / hit_p50) : 0.0

      if (json_out == 1) {
        printf "{\"ok\":true,\"mode\":\"apache_log\",\"total_lines\":%d,\"classified\":%d,\"hit_count\":%d,\"miss_count\":%d,\"hit_ratio_pct\":%.2f,\"miss_p50_ms\":%.3f,\"miss_p95_ms\":%.3f,\"miss_mean_ms\":%.3f,\"hit_p50_ms\":%.3f,\"hit_p95_ms\":%.3f,\"hit_mean_ms\":%.3f,\"p50_delta_ms\":%.3f,\"speedup_x\":%.2f}\n",
          total_lines, classified, hit_cnt, miss_cnt, hit_ratio,
          miss_p50, miss_p95, miss_mean, hit_p50, hit_p95, hit_mean, delta_p50, speedup
      } else {
        printf "=== PapiHost Apache Access Log Cache Analysis ===\n"
        printf "Lines scanned : %d (classified HIT/MISS: %d)\n", total_lines, classified
        printf "Apache HITs   : %d (%.2f%%) | p50=%.2f ms | p95=%.2f ms | mean=%.2f ms\n", hit_cnt, hit_ratio, hit_p50, hit_p95, hit_mean
        printf "PHP MISSes    : %d (%.2f%%) | p50=%.2f ms | p95=%.2f ms | mean=%.2f ms\n", miss_cnt, (classified > 0 ? 100.0 - hit_ratio : 0.0), miss_p50, miss_p95, miss_mean
        printf "TTFB/Serve p50 Delta: %.2f ms saved (%.2fx faster on Apache HIT)\n", delta_p50, speedup
      }
    }
  ' "${APACHE_LOG}"
  exit 0
fi

# -----------------------------------------------------------------------------
# Mode A: Live curl Cold MISS vs Apache HIT TTFB Measurement
# -----------------------------------------------------------------------------
if ! command -v curl >/dev/null 2>&1; then
  echo "Error: curl is required." >&2
  exit 1
fi
if ! command -v awk >/dev/null 2>&1; then
  echo "Error: awk is required." >&2
  exit 1
fi

if ! [[ "${RUNS}" =~ ^[0-9]+$ ]] || [[ "${RUNS}" -lt 1 ]]; then
  echo "Error: --runs must be a positive integer." >&2
  exit 1
fi

if [[ "${URI_PATH}" != /* ]]; then
  URI_PATH="/${URI_PATH}"
fi

# Discover PHP CLI binary if auto-discovering configured domains
discover_php_bin() {
  if [[ -n "${PHP_BIN}" ]] && command -v "${PHP_BIN}" >/dev/null 2>&1; then
    echo "${PHP_BIN}"
    return
  fi
  for candidate in php8.3-cli php8.2-cli php8.1-cli php; do
    if command -v "${candidate}" >/dev/null 2>&1; then
      echo "${candidate}"
      return
    fi
  done
  echo ""
}

DOMAINS=()
if [[ -n "${DOMAINS_CSV}" ]]; then
  IFS=',' read -r -a DOMAINS <<< "${DOMAINS_CSV}"
elif [[ ${#POSITIONAL_DOMAINS[@]} -gt 0 ]]; then
  DOMAINS=("${POSITIONAL_DOMAINS[@]}")
else
  FOUND_PHP="$(discover_php_bin)"
  if [[ -n "${FOUND_PHP}" ]]; then
    while IFS= read -r host; do
      [[ -n "${host}" ]] && DOMAINS+=("${host}")
    done < <("${FOUND_PHP}" -r '
      $root = $argv[1];
      $hosts = [];
      $compiled = $root . "/config/domains.cache.php";
      if (is_file($compiled)) {
        $map = include $compiled;
        if (is_array($map)) {
          foreach ($map as $h => $entry) {
            if (is_string($h) && (!is_array($entry) || ($entry["cache_public"] ?? true))) {
              $hosts[$h] = true;
            }
          }
        }
      }
      $cfgPath = getenv("PAPIHOST_CONFIG_PATH") ?: ($root . "/config/config.php");
      if ($hosts === [] && is_file($cfgPath)) {
        $cfg = include $cfgPath;
        if (is_array($cfg) && isset($cfg["domains"]) && is_array($cfg["domains"])) {
          foreach ($cfg["domains"] as $h => $entry) {
            if (is_string($h) && (!is_array($entry) || ($entry["cache_public"] ?? true))) {
              $hosts[strtolower(trim($h))] = true;
            }
          }
        }
      }
      ksort($hosts);
      foreach (array_keys($hosts) as $h) {
        echo $h . "\n";
      }
    ' "${PHP_SRC_DIR}" 2>/dev/null || true)
  fi
fi

if [[ ${#DOMAINS[@]} -eq 0 ]]; then
  echo "Error: No domains provided and none discovered in php-src/config/domains.cache.php or config/config.php." >&2
  echo "Pass domains explicitly via --domains=\"example.com,site2.com\"." >&2
  exit 1
fi

PORT=443
if [[ "${SCHEME}" == "http" ]]; then
  PORT=80
fi

# Map URI_PATH to expected static file inside public/cache/public/<domain>
target_rel_file() {
  local p="$1"
  if [[ "${p}" == "/" ]]; then
    echo "index.html"
  elif [[ "${p}" == */ ]]; then
    echo "${p#/}index.html"
  else
    echo "${p#/}"
  fi
}

# Execute a single curl probe and print: http_code|ttfb_ms|total_ms|size_bytes|cache_header
probe_url() {
  local domain="$1"
  local url="$2"
  local hdr_file
  hdr_file="$(mktemp)"

  local curl_args=(-sS --max-time "${TIMEOUT}" -D "${hdr_file}" -o /dev/null)
  if [[ "${INSECURE}" -eq 1 ]]; then
    curl_args+=(-k)
  fi
  if [[ -n "${RESOLVE_IP}" ]]; then
    curl_args+=(--resolve "${domain}:${PORT}:${RESOLVE_IP}")
  fi

  local metrics
  metrics="$(curl "${curl_args[@]}" -w '%{http_code}|%{time_starttransfer}|%{time_total}|%{size_download}' "${url}" 2>/dev/null || echo '000|0|0|0')"

  local cache_hdr
  cache_hdr="$(awk -F': ' 'tolower($1)=="x-papihost-cache" {gsub(/\r/,"",$2); print toupper($2); exit}' "${hdr_file}" 2>/dev/null || true)"
  rm -f "${hdr_file}"
  [[ -z "${cache_hdr}" ]] && cache_hdr="NONE"

  awk -F'|' -v ch="${cache_hdr}" 'BEGIN {OFS="|"} {
    printf "%d|%.3f|%.3f|%d|%s\n", ($1 + 0), ($2 * 1000.0), ($3 * 1000.0), ($4 + 0), ch
  }' <<< "${metrics}"
}

json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  printf '%s' "${s}"
}

OVERALL_OK=1
JSON_ITEMS=()

if [[ "${JSON_OUTPUT}" -eq 0 ]]; then
  echo "=================================================================================================="
  echo "  PapiHost Cold MISS vs Apache Zero-PHP HIT TTFB Verification"
  echo "=================================================================================================="
  printf "Scheme: %s | Path: %s | Warm Runs/Domain: %d | Local Purge: %s\n" \
    "${SCHEME}" "${URI_PATH}" "${RUNS}" "$([[ ${PURGE_LOCAL} -eq 1 ]] && echo 'yes' || echo 'no')"
  echo "--------------------------------------------------------------------------------------------------"
  printf "%-28s %6s %9s %9s %9s %9s %8s %6s %8s\n" \
    "DOMAIN" "COLD" "MISS(ms)" "HIT p50" "HIT p95" "DELTA" "SPEEDUP" "HITS" "/cache/"
  echo "--------------------------------------------------------------------------------------------------"
fi

REL_FILE="$(target_rel_file "${URI_PATH}")"

for raw_domain in "${DOMAINS[@]}"; do
  domain="$(printf '%s' "${raw_domain}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
  [[ -z "${domain}" ]] && continue

  # Basic hostname sanity check (prevents path traversal during --purge-local)
  if ! [[ "${domain}" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || [[ "${domain}" == *".."* ]]; then
    echo "Skipping invalid domain name: ${domain}" >&2
    OVERALL_OK=0
    continue
  fi

  url="${SCHEME}://${domain}${URI_PATH}"

  if [[ "${PURGE_LOCAL}" -eq 1 ]]; then
    local_target="${PUBLIC_CACHE_DIR}/${domain}/${REL_FILE}"
    if [[ -f "${local_target}" && ! -L "${local_target}" ]]; then
      rm -f "${local_target}"
    fi
  fi

  # 1. Cold Request (expecting MISS when cache was cold/purged)
  cold_res="$(probe_url "${domain}" "${url}")"
  IFS='|' read -r cold_code cold_ttfb_ms cold_total_ms cold_size cold_cache_hdr <<< "${cold_res}"

  # 2. Warm Requests (expecting Apache 2.4 HIT)
  warm_ttfbs=()
  warm_hit_count=0
  warm_200_count=0
  for ((i = 1; i <= RUNS; i++)); do
    w_res="$(probe_url "${domain}" "${url}")"
    IFS='|' read -r w_code w_ttfb_ms w_total_ms w_size w_cache_hdr <<< "${w_res}"
    warm_ttfbs+=("${w_ttfb_ms}")
    if [[ "${w_code}" == "200" ]]; then
      warm_200_count=$((warm_200_count + 1))
    fi
    if [[ "${w_cache_hdr}" == "HIT" ]]; then
      warm_hit_count=$((warm_hit_count + 1))
    fi
  done

  # 3. Direct /cache/public/<domain>/index.html Security Guard Probe (expecting HTTP 404)
  direct_cache_url="${SCHEME}://${domain}/cache/public/${domain}/index.html"
  direct_res="$(probe_url "${domain}" "${direct_cache_url}")"
  IFS='|' read -r direct_code _ _ _ _ <<< "${direct_res}"

  # Compute warm HIT p50 / p95 / mean / delta / speedup via awk
  stats_line="$(printf '%s\n' "${warm_ttfbs[@]}" | awk -v cold="${cold_ttfb_ms}" '
    { n++; a[n] = $1 + 0; sum += $1 + 0 }
    END {
      for (i = 2; i <= n; i++) {
        t = a[i]; j = i - 1
        while (j >= 1 && a[j] > t) { a[j + 1] = a[j]; j-- }
        a[j + 1] = t
      }
      p50_i = int(0.50 * (n - 1) + 0.5) + 1
      p95_i = int(0.95 * (n - 1) + 0.5) + 1
      if (p50_i < 1) p50_i = 1; if (p50_i > n) p50_i = n
      if (p95_i < 1) p95_i = 1; if (p95_i > n) p95_i = n
      p50 = a[p50_i]
      p95 = a[p95_i]
      mean = (n > 0) ? (sum / n) : 0.0
      delta = (cold + 0) - p50
      speedup = (p50 > 0) ? ((cold + 0) / p50) : 0.0
      printf "%.3f|%.3f|%.3f|%.3f|%.2f\n", p50, p95, mean, delta, speedup
    }
  ')"
  IFS='|' read -r hit_p50_ms hit_p95_ms hit_mean_ms delta_ms speedup_x <<< "${stats_line}"

  domain_ok="true"
  if [[ "${cold_code}" != "200" || "${warm_200_count}" -ne "${RUNS}" || "${direct_code}" != "404" ]]; then
    domain_ok="false"
    OVERALL_OK=0
  fi

  if [[ "${JSON_OUTPUT}" -eq 0 ]]; then
    printf "%-28s %6s %9.2f %9.2f %9.2f %+9.2f %7.2fx %3d/%-2d %8s\n" \
      "${domain}" \
      "${cold_cache_hdr}" \
      "${cold_ttfb_ms}" \
      "${hit_p50_ms}" \
      "${hit_p95_ms}" \
      "${delta_ms}" \
      "${speedup_x}" \
      "${warm_hit_count}" \
      "${RUNS}" \
      "HTTP ${direct_code}"
  fi

  JSON_ITEMS+=("{\"domain\":\"$(json_escape "${domain}")\",\"ok\":${domain_ok},\"cold\":{\"http_code\":${cold_code},\"cache_header\":\"$(json_escape "${cold_cache_hdr}")\",\"ttfb_ms\":${cold_ttfb_ms},\"total_ms\":${cold_total_ms},\"size_bytes\":${cold_size}},\"warm\":{\"runs\":${RUNS},\"http_200_count\":${warm_200_count},\"hit_count\":${warm_hit_count},\"ttfb_p50_ms\":${hit_p50_ms},\"ttfb_p95_ms\":${hit_p95_ms},\"ttfb_mean_ms\":${hit_mean_ms}},\"ttfb_delta_ms\":${delta_ms},\"speedup_x\":${speedup_x},\"direct_cache_probe_http_code\":${direct_code}}")
done

if [[ "${JSON_OUTPUT}" -eq 1 ]]; then
  joined="$(IFS=','; echo "${JSON_ITEMS[*]}")"
  printf '{"ok":%s,"mode":"curl_ttfb","scheme":"%s","path":"%s","runs":%d,"domains":[%s]}\n' \
    "$([[ ${OVERALL_OK} -eq 1 ]] && echo 'true' || echo 'false')" \
    "$(json_escape "${SCHEME}")" \
    "$(json_escape "${URI_PATH}")" \
    "${RUNS}" \
    "${joined}"
else
  echo "--------------------------------------------------------------------------------------------------"
  if [[ "${OVERALL_OK}" -eq 1 ]]; then
    echo "OVERALL: PASS (all domains returned HTTP 200 and blocked direct /cache/ with HTTP 404)"
  else
    echo "OVERALL: WARN/FAIL (check HTTP status codes, X-PapiHost-Cache HIT headers, or /cache/ 404 guard)"
  fi
  echo "=================================================================================================="
fi

exit $(( OVERALL_OK == 1 ? 0 : 1 ))
