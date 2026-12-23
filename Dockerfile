# ─────────────────────────────────────────────────────────────────────────────
# Stage 1: Builder
# Install all dependencies (dev + prod) and compile TypeScript.
# ─────────────────────────────────────────────────────────────────────────────
FROM node:22-alpine AS builder

WORKDIR /app

# Install pnpm via npm — avoids corepack hitting the npm registry at build time
RUN npm install -g pnpm@10.34.7 --prefer-offline

# Copy dependency manifests first — maximises Docker layer cache hits.
# A code change won't invalidate the install layer unless these change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Copy Prisma schema + config so the postinstall hook (prisma generate)
# can run and write the generated client into ./generated/prisma/
COPY prisma ./prisma
COPY prisma.config.ts ./

# Copy TypeScript configs needed for `nest build`
COPY tsconfig.json tsconfig.build.json nest-cli.json ./

# Install ALL dependencies (dev deps required to compile)
# postinstall runs `prisma generate` automatically
RUN pnpm install --frozen-lockfile

# Copy application source
COPY src ./src
COPY emails ./emails

# Compile — output lands in ./dist (includes dist/src, dist/emails, dist/generated)
RUN pnpm run build

# ─────────────────────────────────────────────────────────────────────────────
# Stage 2: Production
# Copy the compiled output + node_modules from the builder.
# No reinstall → faster image builds, deterministic output.
# ─────────────────────────────────────────────────────────────────────────────
FROM node:22-alpine AS production

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=10000

# node_modules from the builder already contain the generated Prisma client
# and every runtime + dev dependency (dev deps are needed for prisma CLI in entrypoint)
COPY --from=builder --chown=node:node /app/node_modules ./node_modules

# Compiled application (includes dist/src, dist/emails, dist/generated)
COPY --from=builder --chown=node:node /app/dist ./dist

# Prisma schema + migrations needed by `prisma db push` / `prisma migrate deploy`
COPY --from=builder --chown=node:node /app/prisma ./prisma
COPY --from=builder --chown=node:node /app/prisma.config.ts ./

# package.json is read by some Prisma internals
COPY --chown=node:node package.json ./

# Entrypoint: syncs DB schema then boots the app
COPY --chown=node:node entrypoint.sh ./
RUN chmod +x entrypoint.sh && chown node:node /app

USER node

EXPOSE 10000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 10000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["./entrypoint.sh"]
