#!/bin/sh
# ==============================================================================
# Idempotent MinIO Bucket & Least-Privilege App Policy Initializer
# ==============================================================================
# Uses MINIO_ROOT_USER / MINIO_ROOT_PASSWORD (admin) to:
#   1. Create private bucket MINIO_BUCKET (anonymous access = none)
#   2. Create/update bucket-scoped IAM policy restricted ONLY to MINIO_BUCKET
#      (no CreateBucket, no ListAllMyBuckets, no access to any other bucket)
#   3. Create/update app account MINIO_ACCESS_KEY / MINIO_SECRET_KEY and attach
#      the restricted policy
# Supports one or multiple space-separated endpoints via MINIO_ENDPOINTS.
# NEVER prints passwords or secret keys.
# ==============================================================================
set -eu

: "${MINIO_ENDPOINTS:?MINIO_ENDPOINTS is required (e.g. http://minio-1:9000)}"
: "${MINIO_ROOT_USER:?MINIO_ROOT_USER is required}"
: "${MINIO_ROOT_PASSWORD:?MINIO_ROOT_PASSWORD is required}"
: "${MINIO_ACCESS_KEY:?MINIO_ACCESS_KEY is required}"
: "${MINIO_SECRET_KEY:?MINIO_SECRET_KEY is required}"
: "${MINIO_BUCKET:=presensi-audio}"

POLICY_NAME="${MINIO_BUCKET}-rw"
POLICY_FILE="/tmp/${POLICY_NAME}.json"

cat > "$POLICY_FILE" <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "s3:GetBucketLocation",
        "s3:ListBucket"
      ],
      "Resource": [
        "arn:aws:s3:::${MINIO_BUCKET}"
      ]
    },
    {
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject",
        "s3:DeleteObject",
        "s3:AbortMultipartUpload",
        "s3:ListMultipartUploadParts"
      ],
      "Resource": [
        "arn:aws:s3:::${MINIO_BUCKET}/*"
      ]
    }
  ]
}
EOF

idx=0
for endpoint in $MINIO_ENDPOINTS; do
  idx=$((idx + 1))
  alias_name="m${idx}"
  echo "[minio-init] Configuring ${endpoint} (bucket=${MINIO_BUCKET}, policy=${POLICY_NAME})..."
  mc alias set "$alias_name" "$endpoint" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
  mc mb --ignore-existing "${alias_name}/${MINIO_BUCKET}" >/dev/null
  mc anonymous set none "${alias_name}/${MINIO_BUCKET}" >/dev/null

  # Create or replace least-privilege bucket policy idempotently
  mc admin policy create "$alias_name" "$POLICY_NAME" "$POLICY_FILE" >/dev/null

  # Create or update app user credentials idempotently (never echo secret)
  mc admin user add "$alias_name" "$MINIO_ACCESS_KEY" "$MINIO_SECRET_KEY" >/dev/null

  # Attach policy (ignore already-attached message safely)
  mc admin policy attach "$alias_name" "$POLICY_NAME" --user "$MINIO_ACCESS_KEY" >/dev/null 2>&1 || true

  echo "[minio-init] Ready: ${endpoint} -> private bucket '${MINIO_BUCKET}' + restricted user '${MINIO_ACCESS_KEY}'."
done

rm -f "$POLICY_FILE"
