#!/bin/sh
set -e

echo "==> [entrypoint] Applying database schema..."
# Refuse destructive drift instead of silently discarding production data.
if [ "${USE_PRISMA_MIGRATE:-false}" = "true" ]; then
  node_modules/.bin/prisma migrate deploy
else
  node_modules/.bin/prisma db push
fi

echo "==> [entrypoint] Starting application..."
exec node dist/src/main
