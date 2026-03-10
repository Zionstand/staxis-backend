#!/bin/sh
set -e

echo "==> [entrypoint] Applying database schema..."
node_modules/.bin/prisma db push

echo "==> [entrypoint] Starting application..."
exec node dist/src/main
