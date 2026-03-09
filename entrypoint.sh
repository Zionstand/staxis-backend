#!/bin/sh
set -e

echo "==> [entrypoint] Starting Care+ API container..."

# ─── Wait for PostgreSQL ──────────────────────────────────────────────────────
# The healthcheck on the postgres service should have already passed before
# Docker Compose starts this container (depends_on: condition: service_healthy).
# This loop is a belt-and-suspenders guard for manual `docker run` usage.
echo "==> [entrypoint] Waiting for database to be ready..."
until node_modules/.bin/prisma db execute --stdin --schema=prisma/schema.prisma <<< "SELECT 1" > /dev/null 2>&1; do
  echo "    Database not ready yet — retrying in 2s..."
  sleep 2
done
echo "==> [entrypoint] Database is ready."

# ─── Apply schema ─────────────────────────────────────────────────────────────
# `prisma db push` syncs the Prisma schema directly to the database.
# Once you create proper migration files with `prisma migrate dev --name init`
# locally and commit them, replace the line below with:
#   node_modules/.bin/prisma migrate deploy
echo "==> [entrypoint] Applying database schema..."
node_modules/.bin/prisma db push --skip-generate

echo "==> [entrypoint] Schema applied successfully."

# ─── Start application ───────────────────────────────────────────────────────
echo "==> [entrypoint] Booting NestJS application on port ${PORT:-10000}..."
exec node dist/src/main
