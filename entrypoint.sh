#!/bin/sh
set -e

echo "==> [entrypoint] Applying database schema..."
# Refuse destructive drift instead of silently discarding production data.
node_modules/.bin/prisma db push

echo "==> [entrypoint] Starting application..."
exec node dist/src/main
