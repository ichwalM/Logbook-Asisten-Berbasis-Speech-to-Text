#!/usr/bin/env bash
# ==============================================================================
# Idempotent MySQL 8.0 InnoDB Cluster Bootstrap & Schema Migration Script
# ==============================================================================
# Consistently uses group_replication_communication_stack = MYSQL on SQL port
# 3307 (localAddress = <node-host>:3307; NO separate XCOM port).
#
# Strict Verification:
#   - Fails clearly with non-zero exit if fewer than 3 members are ONLINE
#     or if communicationStack != MYSQL or primary count != 1.
#   - Separates MYSQL_ROOT_PASSWORD (all 3 nodes), MYSQL_CLUSTER_ADMIN_USER /
#     MYSQL_CLUSTER_ADMIN_PASSWORD (cluster & MySQL Router), and least-privilege
#     MYSQL_APP_USER / MYSQL_APP_PASSWORD (API & Worker).
#   - Runs SQL migrations from db/migrations/ ONLY (never seeds local demo
#     accounts in staging!).
#
# Never prints passwords or secrets to stdout/logs.
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
ENV_FILE="${ENV_FILE:-${REPO_ROOT}/infra/staging.env}"
DRY_RUN="false"
SKIP_MIGRATIONS="false"

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN="true" ;;
    --skip-migrations) SKIP_MIGRATIONS="true" ;;
    --env=*) ENV_FILE="${arg#*=}" ;;
    -h|--help)
      echo "Usage: $0 [--env=path/to/staging.env] [--skip-migrations] [--dry-run]"
      exit 0
      ;;
    *)
      echo "[bootstrap-cluster] Unknown argument: $arg" >&2
      exit 1
      ;;
  esac
done

if [[ -n "$ENV_FILE" && -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
elif [[ "$ENV_FILE" != "none" ]]; then
  echo "[bootstrap-cluster] ERROR: Env file not found at $ENV_FILE" >&2
  echo "[bootstrap-cluster] Copy infra/staging.env.example to infra/staging.env or pass --env=none with exported vars." >&2
  exit 1
fi

: "${VM1_TAILSCALE_IP:=100.125.42.2}"
: "${VM2_TAILSCALE_IP:=100.110.1.65}"
: "${VM_MASTER_TAILSCALE_IP:=100.118.113.122}"
: "${MYSQL_HOST_PORT:=3307}"
: "${MYSQL_CLUSTER_NAME:=presensiCluster}"
: "${MYSQL_CLUSTER_ADMIN_USER:=icadmin}"
: "${MYSQL_DATABASE:=presensi_asisten}"
: "${MYSQL_APP_USER:=presensi_app}"
: "${MYSQLSH_IMAGE:=mysql/mysql-operator:latest}"
: "${DOCKER_NETWORK:=host}"

export VM1_TAILSCALE_IP VM2_TAILSCALE_IP VM_MASTER_TAILSCALE_IP \
  MYSQL_HOST_PORT MYSQL_CLUSTER_NAME MYSQL_CLUSTER_ADMIN_USER \
  MYSQL_CLUSTER_ADMIN_PASSWORD MYSQL_ROOT_PASSWORD \
  MYSQL_DATABASE MYSQL_APP_USER MYSQL_APP_PASSWORD

for req in MYSQL_ROOT_PASSWORD MYSQL_CLUSTER_ADMIN_PASSWORD MYSQL_APP_PASSWORD; do
  if [[ -z "${!req:-}" ]]; then
    echo "[bootstrap-cluster] ERROR: Required variable $req is empty" >&2
    exit 1
  fi
done

echo "[bootstrap-cluster] Cluster     : ${MYSQL_CLUSTER_NAME} (communicationStack=MYSQL)"
echo "[bootstrap-cluster] Nodes       : VM1=${VM1_TAILSCALE_IP}:${MYSQL_HOST_PORT}, VM2=${VM2_TAILSCALE_IP}:${MYSQL_HOST_PORT}, VM_MASTER=${VM_MASTER_TAILSCALE_IP}:${MYSQL_HOST_PORT}"
echo "[bootstrap-cluster] Docker Net  : ${DOCKER_NETWORK} | DB: ${MYSQL_DATABASE} | Migrations: $([[ "$SKIP_MIGRATIONS" == "true" ]] && echo skipped || echo enabled)"

if [[ "$DRY_RUN" == "true" ]]; then
  echo "[bootstrap-cluster] DRY-RUN mode: would bootstrap 3-node MYSQL-stack InnoDB Cluster, enforce all 3 ONLINE, configure least-privilege app user, and apply db/migrations/*.sql (NO demo seed)."
  exit 0
fi

TMP_JS="$(mktemp)"
chmod 644 "$TMP_JS"
trap 'rm -f "$TMP_JS"' EXIT

cat > "$TMP_JS" <<'EOF'
const rootPass = os.getenv("MYSQL_ROOT_PASSWORD");
const adminUser = os.getenv("MYSQL_CLUSTER_ADMIN_USER");
const adminPass = os.getenv("MYSQL_CLUSTER_ADMIN_PASSWORD");
const clusterName = os.getenv("MYSQL_CLUSTER_NAME");
const sqlPort = Number(os.getenv("MYSQL_HOST_PORT"));

const nodes = [
  { name: "VM1", host: os.getenv("VM1_TAILSCALE_IP"), weight: 60 },
  { name: "VM2", host: os.getenv("VM2_TAILSCALE_IP"), weight: 50 },
  { name: "VM_MASTER", host: os.getenv("VM_MASTER_TAILSCALE_IP"), weight: 30 },
];

function uriFor(user, pass, host) {
  return { user, password: pass, host, port: sqlPort };
}

function tryConfigure(node) {
  print(`[mysqlsh] Configuring instance ${node.name} (${node.host}:${sqlPort})...`);
  try {
    // Check whether clusterAdmin already exists before calling configureInstance
    shell.connect(uriFor("root", rootPass, node.host));
    const res = session.runSql(
      "SELECT COUNT(*) FROM mysql.user WHERE User = ?",
      [adminUser],
    ).fetchOne();
    const adminExists = Number(res[0]) > 0;
    if (!adminExists) {
      dba.configureInstance(uriFor("root", rootPass, node.host), {
        clusterAdmin: adminUser,
        clusterAdminPassword: adminPass,
        interactive: false,
        restart: false,
      });
    } else {
      dba.configureInstance(uriFor("root", rootPass, node.host), {
        interactive: false,
        restart: false,
      });
    }
    // Verify clusterAdmin account can authenticate cleanly
    shell.connect(uriFor(adminUser, adminPass, node.host));
    print(`[mysqlsh] Instance ${node.name} configured and verified.`);
    return true;
  } catch (err) {
    print(`[mysqlsh] ERROR: Instance ${node.name} (${node.host}:${sqlPort}) unreachable or failed configure: ${err.message}`);
    return false;
  }
}

const reachable = [];
const unreachable = [];
for (const n of nodes) {
  if (tryConfigure(n)) {
    reachable.push(n);
  } else {
    unreachable.push(n);
  }
}

if (reachable.length < 3) {
  const missingNames = unreachable.map((u) => `${u.name}(${u.host}:${sqlPort})`).join(", ");
  throw new Error(
    `STRICT 3-NODE CHECK FAILED: Only ${reachable.length}/3 MySQL nodes are reachable (missing: ${missingNames}). All 3 nodes must be ONLINE before completing bootstrap.`,
  );
}

// Connect cluster session via first node (or whichever node currently owns cluster metadata)
let cluster = null;
for (const n of reachable) {
  try {
    shell.connect(uriFor(adminUser, adminPass, n.host));
    cluster = dba.getCluster(clusterName);
    print(`[mysqlsh] Connected to existing cluster '${clusterName}' via ${n.name}.`);
    break;
  } catch (err) {
    const msg = String(err.message || err);
    if (
      msg.includes("rebootClusterFromCompleteOutage") ||
      msg.includes("no quorum") ||
      msg.includes("not part of a replication group")
    ) {
      print(`[mysqlsh] Cluster metadata exists on ${n.name} but group is offline; attempting rebootClusterFromCompleteOutage...`);
      try {
        cluster = dba.rebootClusterFromCompleteOutage(clusterName, {
          force: true,
          interactive: false,
        });
        print(`[mysqlsh] Cluster '${clusterName}' rebooted from complete outage on ${n.name}.`);
        break;
      } catch (rebootErr) {
        print(`[mysqlsh] Reboot attempt on ${n.name} did not succeed: ${rebootErr.message}`);
      }
    }
  }
}

if (!cluster) {
  const seedNode = reachable[0];
  print(`[mysqlsh] Creating new InnoDB Cluster '${clusterName}' on ${seedNode.name} (${seedNode.host}:${sqlPort}) with communicationStack=MYSQL...`);
  shell.connect(uriFor(adminUser, adminPass, seedNode.host));
  cluster = dba.createCluster(clusterName, {
    communicationStack: "MYSQL",
    localAddress: `${seedNode.host}:${sqlPort}`,
    memberWeight: seedNode.weight,
    interactive: false,
  });
  print(`[mysqlsh] Cluster '${clusterName}' created with communicationStack=MYSQL.`);
}

// Ensure all 3 members are added or rejoined using localAddress=<host>:<sqlPort>
const initialStatus = cluster.status();
const initialTopology = (initialStatus && initialStatus.defaultReplicaSet && initialStatus.defaultReplicaSet.topology) || {};

for (const n of reachable) {
  const endpointKey = `${n.host}:${sqlPort}`;
  const memberInfo = initialTopology[endpointKey];

  if (!memberInfo) {
    print(`[mysqlsh] Adding ${n.name} (${endpointKey}) to cluster '${clusterName}'...`);
    cluster.addInstance(uriFor(adminUser, adminPass, n.host), {
      localAddress: `${n.host}:${sqlPort}`,
      memberWeight: n.weight,
      recoveryMethod: "clone",
      interactive: false,
    });
    print(`[mysqlsh] Added ${n.name}.`);
  } else if (memberInfo.status === "MISSING" || memberInfo.status === "(MISSING)") {
    print(`[mysqlsh] Rejoining missing instance ${n.name} (${endpointKey})...`);
    cluster.rejoinInstance(uriFor(adminUser, adminPass, n.host), {
      interactive: false,
    });
    print(`[mysqlsh] Rejoined ${n.name}.`);
  } else {
    print(`[mysqlsh] Member ${n.name} (${endpointKey}) already present: status=${memberInfo.status}, mode=${memberInfo.mode}.`);
  }
}

// Wait briefly for any RECOVERING member to settle ONLINE (up to 45s)
let finalStatus = null;
let onlineCount = 0;
let rwCount = 0;
let commStack = "UNKNOWN";

for (let attempt = 1; attempt <= 15; attempt++) {
  finalStatus = cluster.status({ extended: 1 });
  const rs = finalStatus.defaultReplicaSet || {};
  commStack = rs.communicationStack || "UNKNOWN";
  const topo = rs.topology || {};
  onlineCount = 0;
  rwCount = 0;

  for (const n of nodes) {
    const key = `${n.host}:${sqlPort}`;
    const m = topo[key];
    if (m && m.status === "ONLINE") {
      onlineCount += 1;
      if (m.mode === "R/W") rwCount += 1;
    }
  }

  if (onlineCount === 3 && rwCount === 1) break;
  print(`[mysqlsh] Waiting for 3/3 ONLINE (attempt ${attempt}/15): online=${onlineCount}/3, rw=${rwCount}, stack=${commStack}...`);
  os.sleep(3);
}

const rs = finalStatus.defaultReplicaSet || {};
print(`[mysqlsh] Final Cluster status=${rs.status} communicationStack=${commStack} primary=${rs.primary}`);
for (const [k, v] of Object.entries(rs.topology || {})) {
  print(`[mysqlsh]   - ${k}: status=${v.status} mode=${v.mode}`);
}

if (commStack !== "MYSQL") {
  throw new Error(`STRICT CLUSTER CHECK FAILED: Expected communicationStack='MYSQL', got '${commStack}'.`);
}
if (onlineCount !== 3) {
  throw new Error(`STRICT 3-ONLINE CHECK FAILED: Expected 3/3 members ONLINE, got ${onlineCount}/3.`);
}
if (rwCount !== 1) {
  throw new Error(`STRICT SINGLE-PRIMARY CHECK FAILED: Expected strictly 1 R/W primary, got ${rwCount}.`);
}

print(`[mysqlsh] VERIFIED: 3/3 members ONLINE, communicationStack=MYSQL, single primary=${rs.primary}.`);
EOF

run_mysqlsh() {
  docker run --rm --network "$DOCKER_NETWORK" \
    --entrypoint mysqlsh \
    -v "${TMP_JS}:/tmp/bootstrap.js:ro" \
    -e LC_ALL=C \
    -e MYSQL_ROOT_PASSWORD \
    -e MYSQL_CLUSTER_ADMIN_USER \
    -e MYSQL_CLUSTER_ADMIN_PASSWORD \
    -e MYSQL_CLUSTER_NAME \
    -e MYSQL_HOST_PORT \
    -e VM1_TAILSCALE_IP \
    -e VM2_TAILSCALE_IP \
    -e VM_MASTER_TAILSCALE_IP \
    "$MYSQLSH_IMAGE" \
    --no-wizard --js --file=/tmp/bootstrap.js
}

echo "[bootstrap-cluster] Step 1/3: Bootstrapping & strictly verifying 3-node MYSQL-stack InnoDB Cluster..."
run_mysqlsh

find_primary_host() {
  for ip in "$VM1_TAILSCALE_IP" "$VM2_TAILSCALE_IP" "$VM_MASTER_TAILSCALE_IP"; do
    local primary_ip
    primary_ip="$(docker run --rm --network "$DOCKER_NETWORK" -e MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql:8.0 \
      mysql -h "$ip" -P "$MYSQL_HOST_PORT" -u root -N -s \
      -e "SELECT MEMBER_HOST FROM performance_schema.replication_group_members WHERE MEMBER_ROLE='PRIMARY' AND MEMBER_STATE='ONLINE' LIMIT 1;" 2>/dev/null || true)"
    if [[ -n "$primary_ip" ]]; then
      echo "$primary_ip"
      return 0
    fi
  done
  echo ""
}

PRIMARY_HOST="$(find_primary_host)"
if [[ -z "$PRIMARY_HOST" ]]; then
  echo "[bootstrap-cluster] ERROR: Could not resolve an ONLINE PRIMARY member after bootstrap." >&2
  exit 1
fi

echo "[bootstrap-cluster] Step 2/3: Ensuring database '${MYSQL_DATABASE}' & least-privilege app user '${MYSQL_APP_USER}' on PRIMARY (${PRIMARY_HOST}:${MYSQL_HOST_PORT})..."

docker run --rm -i --network "$DOCKER_NETWORK" -e MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql:8.0 \
  mysql -h "$PRIMARY_HOST" -P "$MYSQL_HOST_PORT" -u root <<SQL
CREATE DATABASE IF NOT EXISTS \`${MYSQL_DATABASE}\`
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '${MYSQL_APP_USER}'@'%' IDENTIFIED WITH mysql_native_password BY '${MYSQL_APP_PASSWORD}';
ALTER USER '${MYSQL_APP_USER}'@'%' IDENTIFIED WITH mysql_native_password BY '${MYSQL_APP_PASSWORD}';
REVOKE ALL PRIVILEGES, GRANT OPTION FROM '${MYSQL_APP_USER}'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE
  ON \`${MYSQL_DATABASE}\`.* TO '${MYSQL_APP_USER}'@'%';
FLUSH PRIVILEGES;
SQL

if [[ "$SKIP_MIGRATIONS" == "false" ]]; then
  echo "[bootstrap-cluster] Step 3/3: Applying idempotent SQL migrations from db/migrations/ on PRIMARY (${PRIMARY_HOST}) (NO demo seed)..."
  if [[ -d "${REPO_ROOT}/db/migrations" ]]; then
    for sql_file in "${REPO_ROOT}"/db/migrations/*.sql; do
      [[ -e "$sql_file" ]] || continue
      echo "[bootstrap-cluster]   -> applying $(basename "$sql_file")"
      docker run --rm -i --network "$DOCKER_NETWORK" -e MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql:8.0 \
        mysql -h "$PRIMARY_HOST" -P "$MYSQL_HOST_PORT" -u root "$MYSQL_DATABASE" < "$sql_file"
    done
  fi
else
  echo "[bootstrap-cluster] Step 3/3: Skipping SQL migrations (--skip-migrations)."
fi

echo "[bootstrap-cluster] DONE. 3/3 ONLINE InnoDB Cluster (MYSQL stack) ready on PRIMARY=${PRIMARY_HOST}:${MYSQL_HOST_PORT}."
