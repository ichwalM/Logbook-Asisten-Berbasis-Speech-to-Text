#!/usr/bin/env bash
# ==============================================================================
# deploy.sh — Unified Deployment, SSH Rsync & Per-VM Env Distribution Script
# Sistem Presensi Asisten Terdistribusi
# ==============================================================================
# Usage:
#   ./deploy.sh master [--no-build]
#       Deploy VM_MASTER stack (Ingress #1, MySQL #3 MYSQL stack, Monitor #1)
#   ./deploy.sh vm1 [--no-build] [--bootstrap]
#       Deploy VM1 stack (+ optional strict 3-ONLINE InnoDB Cluster bootstrap
#       and idempotent bootstrap-admin; NEVER seeds local demo accounts)
#   ./deploy.sh vm2 [--no-build]
#       Deploy VM2 stack (API #2, MySQL #2, MinIO #2, Worker #2, Ingress #2)
#   ./deploy.sh bootstrap-db [--dry-run] [--skip-migrations]
#       Idempotent 3-node MYSQL-stack InnoDB Cluster bootstrap + SQL migrations
#   ./deploy.sh bootstrap-admin
#       Run idempotent initial ADMIN account bootstrap inside presensi-api-1
#   ./deploy.sh sync <master|vm1|vm2|all> [--dry-run] [--dest=DIR] [--local-preview]
#       Rsync repo over SSH reading per-VM user/host/port from tailscale-server.txt
#       and strictly excluding secrets (infra/staging.env, env copies, tailscale-server.txt)
#   ./deploy.sh sync-env <master|vm1|vm2|all> [--dry-run] [--dest=DIR]
#       Distribute ONLY the env variables required by each VM with chmod 600
#   ./deploy.sh local [up|down|status|logs]
#       Manage local E2E Docker Compose stack (docker-compose.local.yml)
#
# Security:
#   - NEVER prints, echoes, logs, or rsyncs infra/staging.env, per-VM env files,
#     or tailscale-server.txt.
# ==============================================================================
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/infra/staging.env}"
TAILSCALE_FILE="${TAILSCALE_FILE:-${REPO_ROOT}/tailscale-server.txt}"
# SSH starts commands in the authenticated account's home directory.
DEPLOY_REMOTE_DIR="${DEPLOY_REMOTE_DIR:-./presensi-asisten}"

usage() {
  cat <<'EOF'
Usage: ./deploy.sh <command> [options]

Commands:
  master [--no-build]                                  Deploy VM_MASTER stack
  vm1 [--no-build] [--bootstrap]                       Deploy VM1 stack (+ optional cluster & admin bootstrap)
  vm2 [--no-build]                                     Deploy VM2 stack
  bootstrap-db [--dry-run] [--skip-migrations]         Strict 3-ONLINE MYSQL-stack InnoDB bootstrap + migrations
  bootstrap-admin                                      Idempotent ADMIN account bootstrap via api-1 (no demo seed)
  sync <master|vm1|vm2|all> [--dry-run] [--dest=DIR] [--local-preview]
                                                       SSH rsync per tailscale-server.txt (excludes all secrets)
  sync-env <master|vm1|vm2|all> [--dry-run] [--dest=DIR]
                                                       Send per-VM filtered env file (chmod 600, least-privilege)
  local [up|down|status|logs]                          Manage local E2E Docker Compose stack

Environment overrides:
  ENV_FILE=/path/to/staging.env                        Override env file path (default: infra/staging.env)
  TAILSCALE_FILE=/path/to/tailscale-server.txt         Override SSH inventory path
  DEPLOY_REMOTE_DIR=DIR                                Override remote path (default: ~/presensi-asisten)
EOF
}

log() {
  echo "[deploy] $*"
}

die() {
  echo "[deploy] ERROR: $*" >&2
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "Required command '$1' is not installed."
}

require_env_file() {
  if [[ ! -f "$ENV_FILE" ]]; then
    die "Environment file not found: $ENV_FILE (copy infra/staging.env.example to infra/staging.env and chmod 600)."
  fi
}

# Parse SSH user@host and port for a role (master|vm1|vm2) from tailscale-server.txt
# Outputs "PORT<TAB>USER_AT_HOST" to stdout ONLY for internal variable capture;
# callers MUST NEVER echo USER_AT_HOST or raw file contents to logs.
resolve_ssh_target() {
  local role="$1"
  [[ -f "$TAILSCALE_FILE" ]] || die "SSH inventory file not found: $TAILSCALE_FILE"

  local section_key=""
  case "$role" in
    master) section_key="VM_MASTER" ;;
    vm1)    section_key="VM1" ;;
    vm2)    section_key="VM2" ;;
    *)      die "Invalid role '${role}' for SSH lookup." ;;
  esac

  python3 - "$TAILSCALE_FILE" "$section_key" <<'PY'
import pathlib, re, sys

path = pathlib.Path(sys.argv[1])
target = sys.argv[2].upper()
lines = path.read_text().splitlines()

in_section = False
port = "22"
dest = ""

for raw in lines:
    line = raw.strip()
    if not line:
        continue
    m_hdr = re.match(r"^(VM_MASTER|VM1|VM2)\s*=", line, re.I)
    if m_hdr:
        in_section = (m_hdr.group(1).upper() == target)
        continue
    if in_section and line.startswith("ssh "):
        tokens = line.split()
        i = 1
        while i < len(tokens):
            if tokens[i] == "-p" and i + 1 < len(tokens):
                port = tokens[i + 1]
                i += 2
            elif "@" in tokens[i]:
                dest = tokens[i]
                i += 1
            else:
                i += 1
        break

if not dest:
    sys.stderr.write(f"[deploy] ERROR: Could not resolve SSH destination for {target} from inventory.\n")
    sys.exit(1)

print(f"{port}\t{dest}")
PY
}

quote_remote_path() {
  local path="${1//\'/\'\\\'\'}"
  printf "'%s'" "$path"
}

# Return the exact least-privilege list of env variable names required by each VM role.
role_env_keys() {
  local role="$1"
  case "$role" in
    master)
      cat <<'EOF'
STAGING_PUBLIC_URL
CLOUDFLARE_TUNNEL_TOKEN
CADDY_HTTP_PORT
VM_MASTER_TAILSCALE_IP
VM1_TAILSCALE_IP
VM2_TAILSCALE_IP
API_HOST_PORT
MYSQL_HOST_PORT
MYSQL_X_PORT
MONITOR_HEALTH_HOST_PORT
MYSQL_ROOT_PASSWORD
HTTP_USER_AGENT
NINEROUTER_A_BASE_URL
NINEROUTER_A_API_KEY
ROUTER_A_PROBE_PATH
MONITOR_INTERNAL_TOKEN
TELEGRAM_BOT_TOKEN
TELEGRAM_CHAT_ID
VM1_REACHABILITY_PORT
VM2_REACHABILITY_PORT
MONITOR_INTERVAL_SEC
MONITOR_FAILURE_THRESHOLD
MONITOR_TIMEOUT_MS
MONITOR_STATUS_MAX_AGE_SEC
MONITOR_PEER_FRESH_MAX_AGE_SEC
MONITOR_DRY_RUN
EOF
      ;;
    vm1)
      cat <<'EOF'
STAGING_PUBLIC_URL
VM_MASTER_TAILSCALE_IP
VM1_TAILSCALE_IP
VM2_TAILSCALE_IP
API_HOST_PORT
MYSQL_HOST_PORT
MYSQL_X_PORT
MYSQL_ROUTER_RW_PORT
MYSQL_ROUTER_RO_PORT
MINIO_API_HOST_PORT
MINIO_CONSOLE_HOST_PORT
WORKER_HEALTH_HOST_PORT
MONITOR_HEALTH_HOST_PORT
MYSQL_ROOT_PASSWORD
MYSQL_CLUSTER_ADMIN_USER
MYSQL_CLUSTER_ADMIN_PASSWORD
MYSQL_DATABASE
MYSQL_APP_USER
MYSQL_APP_PASSWORD
MYSQL_CLUSTER_NAME
MINIO_ROOT_USER
MINIO_ROOT_PASSWORD
MINIO_ACCESS_KEY
MINIO_SECRET_KEY
MINIO_BUCKET
MINIO_REGION
JWT_ACCESS_SECRET
JWT_REFRESH_SECRET
JWT_ACCESS_TTL_SEC
JWT_REFRESH_TTL_SEC
BOOTSTRAP_ADMIN_EMAIL
BOOTSTRAP_ADMIN_PASSWORD
CORS_ORIGIN
HTTP_USER_AGENT
NINEROUTER_A_BASE_URL
NINEROUTER_A_API_KEY
NINEROUTER_A_STT_MODEL
NINEROUTER_A_FORMAT_MODEL
ROUTER_A_MODE
ROUTER_A_PROBE_PATH
NINEROUTER_B_BASE_URL
NINEROUTER_B_API_KEY
NINEROUTER_B_STT_MODEL
NINEROUTER_B_FORMAT_MODEL
ROUTER_B_MODE
ROUTER_B_PROBE_PATH
WORKER_POLL_INTERVAL_MS
WORKER_LEASE_SECONDS
STT_TIMEOUT_MS
FORMAT_TIMEOUT_MS
MONITOR_INTERNAL_TOKEN
TELEGRAM_BOT_TOKEN
TELEGRAM_CHAT_ID
VM_MASTER_REACHABILITY_PORT
VM2_REACHABILITY_PORT
MONITOR_INTERVAL_SEC
MONITOR_FAILURE_THRESHOLD
MONITOR_TIMEOUT_MS
MONITOR_STATUS_MAX_AGE_SEC
MONITOR_PEER_FRESH_MAX_AGE_SEC
MONITOR_DRY_RUN
EOF
      ;;
    vm2)
      cat <<'EOF'
STAGING_PUBLIC_URL
CLOUDFLARE_TUNNEL_TOKEN
VM2_CADDY_HOST_PORT
VM_MASTER_TAILSCALE_IP
VM1_TAILSCALE_IP
VM2_TAILSCALE_IP
API_HOST_PORT
MYSQL_HOST_PORT
MYSQL_X_PORT
MYSQL_ROUTER_RW_PORT
MYSQL_ROUTER_RO_PORT
MINIO_API_HOST_PORT
MINIO_CONSOLE_HOST_PORT
WORKER_HEALTH_HOST_PORT
MONITOR_HEALTH_HOST_PORT
MYSQL_ROOT_PASSWORD
MYSQL_CLUSTER_ADMIN_USER
MYSQL_CLUSTER_ADMIN_PASSWORD
MYSQL_DATABASE
MYSQL_APP_USER
MYSQL_APP_PASSWORD
MYSQL_CLUSTER_NAME
MINIO_ROOT_USER
MINIO_ROOT_PASSWORD
MINIO_ACCESS_KEY
MINIO_SECRET_KEY
MINIO_BUCKET
MINIO_REGION
JWT_ACCESS_SECRET
JWT_REFRESH_SECRET
JWT_ACCESS_TTL_SEC
JWT_REFRESH_TTL_SEC
CORS_ORIGIN
HTTP_USER_AGENT
NINEROUTER_A_BASE_URL
NINEROUTER_A_API_KEY
NINEROUTER_A_STT_MODEL
NINEROUTER_A_FORMAT_MODEL
ROUTER_A_MODE
ROUTER_A_PROBE_PATH
NINEROUTER_B_BASE_URL
NINEROUTER_B_API_KEY
NINEROUTER_B_STT_MODEL
NINEROUTER_B_FORMAT_MODEL
ROUTER_B_MODE
ROUTER_B_PROBE_PATH
WORKER_POLL_INTERVAL_MS
WORKER_LEASE_SECONDS
STT_TIMEOUT_MS
FORMAT_TIMEOUT_MS
MONITOR_INTERNAL_TOKEN
MONITOR_INTERVAL_SEC
MONITOR_FAILURE_THRESHOLD
MONITOR_TIMEOUT_MS
EOF
      ;;
    *)
      die "Invalid role '${role}' for role_env_keys."
      ;;
  esac
}

check_vm_master_ram() {
  if [[ -r /proc/meminfo ]]; then
    local avail_kb avail_mb
    avail_kb="$(awk '/MemAvailable:/ {print $2}' /proc/meminfo || echo 0)"
    avail_mb="$((avail_kb / 1024))"
    log "VM_MASTER available RAM check: ${avail_mb} MiB available"
    if [[ "$avail_mb" -gt 0 && "$avail_mb" -lt 600 ]]; then
      log "WARNING: Available RAM (${avail_mb} MiB) is below recommended 600 MiB minimum for VM_MASTER stack."
      log "         Check docs/STAGING_RUNBOOK.md (RAM budget section) before enabling heavy workloads."
    fi
  fi
}

compose_up() {
  local role="$1"
  local compose_file="$2"
  local build_flag="$3"

  require_cmd docker
  require_env_file

  log "Validating compose configuration for role '${role}' (silent, no secret output)..."
  docker compose --env-file "$ENV_FILE" -f "$compose_file" config >/dev/null

  log "Deploying role '${role}' using ${compose_file}..."
  if [[ "$build_flag" == "true" ]]; then
    docker compose --env-file "$ENV_FILE" -f "$compose_file" up -d --build --remove-orphans
  else
    docker compose --env-file "$ENV_FILE" -f "$compose_file" up -d --remove-orphans
  fi

  log "Deployment complete for '${role}'. Current service status:"
  docker compose --env-file "$ENV_FILE" -f "$compose_file" ps
}

deploy_master() {
  local build_flag="true"
  for arg in "$@"; do
    case "$arg" in
      --no-build) build_flag="false" ;;
      *) die "Unknown option for master: $arg" ;;
    esac
  done
  check_vm_master_ram
  compose_up "master" "${REPO_ROOT}/infra/compose/vm-master.yml" "$build_flag"
}

bootstrap_admin() {
  require_cmd docker
  require_env_file
  log "Waiting up to 45s for presensi-api-1 + MySQL Router readiness before bootstrap-admin..."
  local i
  for i in $(seq 1 15); do
    if docker compose --env-file "$ENV_FILE" -f "${REPO_ROOT}/infra/compose/vm1.yml" \
      exec -T api-1 wget -qO- http://127.0.0.1:3000/api/v1/health >/dev/null 2>&1; then
      break
    fi
    sleep 3
  done
  log "Running idempotent bootstrap-admin via presensi-api-1 (no demo seed accounts)..."
  docker compose --env-file "$ENV_FILE" -f "${REPO_ROOT}/infra/compose/vm1.yml" \
    exec -T api-1 node dist/cli/bootstrap-admin.js
}

deploy_vm1() {
  local build_flag="true"
  local do_bootstrap="false"

  for arg in "$@"; do
    case "$arg" in
      --no-build) build_flag="false" ;;
      --bootstrap) do_bootstrap="true" ;;
      *) die "Unknown option for vm1: $arg (Note: --seed is local-only and disabled for staging)" ;;
    esac
  done

  if [[ "$do_bootstrap" == "true" ]]; then
    require_cmd docker
    require_env_file
    log "Starting mysql-node1 (waiting until healthy) before strict 3-node InnoDB Cluster bootstrap..."
    docker compose --env-file "$ENV_FILE" -f "${REPO_ROOT}/infra/compose/vm1.yml" up -d --wait mysql-node1
    log "Running idempotent 3-node MYSQL-stack InnoDB Cluster bootstrap + migrations..."
    ENV_FILE="$ENV_FILE" "${REPO_ROOT}/infra/mysql/bootstrap-cluster.sh"
  fi

  compose_up "vm1" "${REPO_ROOT}/infra/compose/vm1.yml" "$build_flag"

  if [[ "$do_bootstrap" == "true" ]]; then
    bootstrap_admin
  fi
}

deploy_vm2() {
  local build_flag="true"
  for arg in "$@"; do
    case "$arg" in
      --no-build) build_flag="false" ;;
      *) die "Unknown option for vm2: $arg" ;;
    esac
  done
  compose_up "vm2" "${REPO_ROOT}/infra/compose/vm2.yml" "$build_flag"
}

bootstrap_db() {
  ENV_FILE="$ENV_FILE" "${REPO_ROOT}/infra/mysql/bootstrap-cluster.sh" "$@"
}

sync_target() {
  require_cmd rsync
  require_cmd python3

  local target="${1:-}"
  shift || true
  [[ -n "$target" ]] || die "Usage: ./deploy.sh sync <master|vm1|vm2|all> [--dry-run] [--dest=DIR] [--local-preview]"

  local dry_run="false"
  local local_preview="false"
  local remote_dir="$DEPLOY_REMOTE_DIR"

  for arg in "$@"; do
    case "$arg" in
      --dry-run)       dry_run="true" ;;
      --local-preview) local_preview="true" ;;
      --dest=*)        remote_dir="${arg#*=}" ;;
      *) die "Unknown option for sync: $arg" ;;
    esac
  done

  local roles=()
  case "$target" in
    master) roles=("master") ;;
    vm1)    roles=("vm1") ;;
    vm2)    roles=("vm2") ;;
    all)    roles=("master" "vm1" "vm2") ;;
    *)      die "Invalid sync target '${target}'. Expected master, vm1, vm2, or all." ;;
  esac

  # Strict exclusion list: NEVER ship secrets, per-VM env copies, SSH inventory, git history, or build caches!
  # Explicit --include rules for safe templates MUST precede broader --exclude rules.
  [[ -n "$remote_dir" ]] || die "Remote destination must be non-empty."
  local rsync_opts=(
    -azv
    --secluded-args
    --delete
    --include=.env.example
    --include=infra/staging.env.example
    --exclude=.git/
    --exclude=infra/staging.env
    --exclude=infra/staging.env.*
    --exclude='infra/staging.env *'
    --exclude=infra/.staging.env.*
    --exclude=infra/*.env
    --exclude=infra/*.env.local
    --exclude=infra/env.*
    --exclude=tailscale-server*.txt
    --exclude=/account.md
    --exclude=.env
    --exclude=.env.*
    --exclude=*.env.local
    --exclude=node_modules/
    --exclude=dist/
    --exclude=build/
    --exclude=.dart_tool/
    --exclude=coverage/
    --exclude=tmp/
    --exclude=*.log
  )

  if [[ "$dry_run" == "true" ]]; then
    rsync_opts+=(--dry-run --itemize-changes)
  fi

  local failed=0
  for role in "${roles[@]}"; do
    if [[ "$local_preview" == "true" ]]; then
      log "[LOCAL-PREVIEW] Checking rsync exclusion list for role '${role}' (no SSH)..."
      local preview_dir
      preview_dir="$(mktemp -d)"
      rsync "${rsync_opts[@]}" --dry-run --itemize-changes "${REPO_ROOT}/" "${preview_dir}/"
      rm -rf "$preview_dir"
      log "[LOCAL-PREVIEW] Verified secret exclusions for '${role}'."
      continue
    fi

    local resolved ssh_port ssh_dest
    resolved="$(resolve_ssh_target "$role")"
    IFS=$'\t' read -r ssh_port ssh_dest <<< "$resolved"

    local ssh_cmd="ssh -p ${ssh_port} -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new"
    if [[ "$dry_run" == "true" ]]; then
      log "[SSH DRY-RUN] Testing rsync over SSH to role '${role}' (credentials/host redacted)..."
      if rsync "${rsync_opts[@]}" -e "$ssh_cmd" "${REPO_ROOT}/" "${ssh_dest}:${remote_dir}/"; then
        log "[SSH DRY-RUN] PASS for role '${role}'."
      else
        log "[SSH DRY-RUN] FAIL for role '${role}' (check SSH key/auth or remote directory '${remote_dir}')."
        failed=1
      fi
    else
      log "Syncing repository over SSH to role '${role}'..."
      ssh -p "$ssh_port" -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new \
        "$ssh_dest" "mkdir -p -- $(quote_remote_path "$remote_dir")"
      rsync "${rsync_opts[@]}" -e "$ssh_cmd" "${REPO_ROOT}/" "${ssh_dest}:${remote_dir}/"
      log "Code sync complete for role '${role}'. Run './deploy.sh sync-env ${role}' to distribute per-VM env securely."
    fi
  done

  return "$failed"
}

sync_env() (
  require_cmd python3
  require_env_file

  local target="${1:-}"
  shift || true
  [[ -n "$target" ]] || die "Usage: ./deploy.sh sync-env <master|vm1|vm2|all> [--dry-run] [--dest=DIR]"

  local dry_run="false"
  local remote_dir="$DEPLOY_REMOTE_DIR"

  for arg in "$@"; do
    case "$arg" in
      --dry-run) dry_run="true" ;;
      --dest=*)  remote_dir="${arg#*=}" ;;
      *) die "Unknown option for sync-env: $arg" ;;
    esac
  done

  local roles=()
  case "$target" in
    master) roles=("master") ;;
    vm1)    roles=("vm1") ;;
    vm2)    roles=("vm2") ;;
    all)    roles=("master" "vm1" "vm2") ;;
    *)      die "Invalid sync-env target '${target}'. Expected master, vm1, vm2, or all." ;;
  esac

  [[ -n "$remote_dir" ]] || die "Remote destination must be non-empty."
  local tmp_dir quoted_infra
  tmp_dir="$(mktemp -d)"
  trap 'rm -rf "$tmp_dir"' EXIT
  quoted_infra="$(quote_remote_path "${remote_dir}/infra")"

  local failed=0
  for role in "${roles[@]}"; do
    local filtered_env="${tmp_dir}/staging.${role}.env"
    local allowed_keys
    allowed_keys="$(role_env_keys "$role")"

    # Filter infra/staging.env strictly to keys needed by this VM role (NEVER echo values!)
    python3 - "$ENV_FILE" "$filtered_env" "$role" "$allowed_keys" <<'PY'
import os, pathlib, sys

src = pathlib.Path(sys.argv[1])
dst = pathlib.Path(sys.argv[2])
role = sys.argv[3]
allowed = {k.strip() for k in sys.argv[4].splitlines() if k.strip()}

out = [f"# Filtered staging env for role={role} (generated by deploy.sh sync-env; chmod 600)"]
included = []
for line in src.read_text().splitlines():
    s = line.strip()
    if not s or s.startswith("#") or "=" not in line:
        continue
    k, _ = line.split("=", 1)
    k = k.strip()
    if k in allowed:
        out.append(line)
        included.append(k)

dst.write_text("\n".join(out) + "\n")
os.chmod(dst, 0o600)
print(f"[deploy] Prepared per-VM env for '{role}' ({len(included)} keys, mode 600): {', '.join(included)}")
PY

    if [[ "$dry_run" == "true" ]]; then
      log "[DRY-RUN] Would transfer filtered env (chmod 600) to role '${role}' at ${remote_dir}/infra/staging.env (values redacted)."
    else
      local resolved ssh_port ssh_dest
      resolved="$(resolve_ssh_target "$role")"
      IFS=$'\t' read -r ssh_port ssh_dest <<< "$resolved"
      log "Transferring filtered per-VM env (chmod 600) to role '${role}'..."
      if ssh -p "$ssh_port" -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new \
          "$ssh_dest" "set -eu
            umask 077
            mkdir -p -- $quoted_infra
            cd -- $quoted_infra
            tmp=\$(mktemp .staging.env.XXXXXX)
            trap 'rm -f -- \"\$tmp\"' EXIT
            cat > \"\$tmp\"
            mv -fT -- \"\$tmp\" staging.env" < "$filtered_env"; then
        log "Delivered per-VM env (chmod 600) to role '${role}'."
      else
        log "FAIL delivering per-VM env to role '${role}'."
        failed=1
      fi
    fi

    rm -f "$filtered_env"
  done

  return "$failed"
)

manage_local() {
  require_cmd docker
  local action="${1:-up}"
  shift || true
  local local_compose="${REPO_ROOT}/docker-compose.local.yml"

  case "$action" in
    up)
      log "Starting full local E2E Docker Compose stack..."
      docker compose -f "$local_compose" up -d --build "$@"
      docker compose -f "$local_compose" ps
      ;;
    down)
      log "Stopping local E2E Docker Compose stack..."
      docker compose -f "$local_compose" down "$@"
      ;;
    status|ps)
      docker compose -f "$local_compose" ps
      ;;
    logs)
      docker compose -f "$local_compose" logs -f --tail=100 "$@"
      ;;
    *)
      die "Unknown local action '${action}'. Expected up, down, status, or logs."
      ;;
  esac
}

main() {
  local cmd="${1:-}"
  shift || true

  case "$cmd" in
    master)          deploy_master "$@" ;;
    vm1)             deploy_vm1 "$@" ;;
    vm2)             deploy_vm2 "$@" ;;
    bootstrap-db)    bootstrap_db "$@" ;;
    bootstrap-admin) bootstrap_admin "$@" ;;
    sync)            sync_target "$@" ;;
    sync-env)        sync_env "$@" ;;
    local)           manage_local "$@" ;;
    -h|--help|"")    usage ;;
    *)               die "Unknown command '${cmd}'. Run './deploy.sh --help' for usage." ;;
  esac
}

main "$@"
