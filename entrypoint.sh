#!/bin/sh
set -e

echo "==> [entrypoint] Applying database schema..."
node_modules/.bin/prisma db push --accept-data-loss

echo "==> [entrypoint] Starting application..."
exec node dist/src/main
