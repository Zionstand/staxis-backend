# ─────────────────────────────────────────────────────────────────────────────
# Staxis — Docker deployment Makefile
#
# Usage on your production server:
#   make deploy        — first-time or full redeploy
#   make up            — start all services
#   make down          — stop all services
#   make restart       — restart all services
#   make rebuild       — rebuild the API image and restart
#   make logs          — tail all container logs
#   make logs-api      — tail API logs only
#   make shell-api     — open a shell inside the running API container
#   make shell-db      — open psql inside the Postgres container
#   make migrate       — run prisma migrate deploy (after adding migrations)
#   make ssl           — provision Let's Encrypt certs via Certbot
#   make backup-db     — dump the Postgres database to ./backups/
#   make status        — show running containers + resource usage
# ─────────────────────────────────────────────────────────────────────────────

COMPOSE       = docker compose --env-file .env
API_CONTAINER = careplus_api
DB_CONTAINER  = careplus_postgres
BACKUP_DIR    = ./backups

.PHONY: help deploy up down restart rebuild logs logs-api logs-nginx \
        shell-api shell-db migrate ssl backup-db status clean

# ── Default target ────────────────────────────────────────────────────────────
help:
	@echo ""
	@echo "  Staxis+ Docker commands"
	@echo ""
	@echo "  make deploy       First-time deploy (build + start)"
	@echo "  make up           Start all services"
	@echo "  make down         Stop all services"
	@echo "  make restart      Restart all services"
	@echo "  make rebuild      Rebuild API image and restart"
	@echo "  make logs         Tail all logs"
	@echo "  make logs-api     Tail API logs"
	@echo "  make logs-nginx   Tail nginx logs"
	@echo "  make shell-api    Shell into running API container"
	@echo "  make shell-db     Open psql in Postgres container"
	@echo "  make migrate      Run prisma migrate deploy"
	@echo "  make ssl          Provision Let's Encrypt certificates"
	@echo "  make backup-db    Dump Postgres to ./backups/"
	@echo "  make status       Show container status + resource usage"
	@echo "  make clean        Remove stopped containers and dangling images"
	@echo ""

# ── First-time deploy ─────────────────────────────────────────────────────────
deploy:
	@echo "==> Checking for .env file..."
	@test -f .env || (echo "ERROR: .env not found. Copy .env.production to .env and fill in values." && exit 1)
	@echo "==> Building images..."
	$(COMPOSE) build --no-cache
	@echo "==> Starting services..."
	$(COMPOSE) up -d
	@echo "==> Tailing logs (Ctrl+C to exit)..."
	$(COMPOSE) logs -f --tail=50

# ── Lifecycle ─────────────────────────────────────────────────────────────────
up:
	$(COMPOSE) up -d

down:
	$(COMPOSE) down

restart:
	$(COMPOSE) restart

rebuild:
	@echo "==> Rebuilding API image..."
	$(COMPOSE) build --no-cache api
	@echo "==> Restarting API container..."
	$(COMPOSE) up -d --force-recreate api

# ── Logs ──────────────────────────────────────────────────────────────────────
logs:
	$(COMPOSE) logs -f --tail=100

logs-api:
	$(COMPOSE) logs -f --tail=100 api

logs-nginx:
	$(COMPOSE) logs -f --tail=100 nginx

# ── Shells ────────────────────────────────────────────────────────────────────
shell-api:
	docker exec -it $(API_CONTAINER) /bin/sh

shell-db:
	docker exec -it $(DB_CONTAINER) psql -U $${POSTGRES_USER:-careplus} -d $${POSTGRES_DB:-careplus}

# ── Database migrations ───────────────────────────────────────────────────────
migrate:
	@echo "==> Running prisma migrate deploy..."
	docker exec $(API_CONTAINER) node_modules/.bin/prisma migrate deploy

# ── SSL (Let's Encrypt via Certbot) ──────────────────────────────────────────
# Usage: make ssl DOMAIN=api.yourdomain.com EMAIL=you@example.com
ssl:
	@test -n "$(DOMAIN)" || (echo "Usage: make ssl DOMAIN=api.yourdomain.com EMAIL=you@example.com" && exit 1)
	@test -n "$(EMAIL)"  || (echo "Usage: make ssl DOMAIN=api.yourdomain.com EMAIL=you@example.com" && exit 1)
	@echo "==> Provisioning Let's Encrypt certificate for $(DOMAIN)..."
	docker run --rm \
		-v "$$(pwd)/nginx/certs:/etc/letsencrypt" \
		-v "$$(pwd)/nginx/certbot/www:/var/www/certbot" \
		-p 80:80 \
		certbot/certbot certonly \
		--webroot \
		--webroot-path=/var/www/certbot \
		--email $(EMAIL) \
		--agree-tos \
		--no-eff-email \
		-d $(DOMAIN)
	@echo ""
	@echo "==> Certificates saved to ./nginx/certs/"
	@echo "==> Uncomment the HTTPS block in nginx/nginx.conf, set server_name to $(DOMAIN), then: make restart"

# ── Database backup ───────────────────────────────────────────────────────────
backup-db:
	@mkdir -p $(BACKUP_DIR)
	@TIMESTAMP=$$(date +%Y%m%d_%H%M%S); \
	DUMP_FILE="$(BACKUP_DIR)/careplus_$${TIMESTAMP}.sql.gz"; \
	echo "==> Dumping database to $${DUMP_FILE}..."; \
	docker exec $(DB_CONTAINER) pg_dump \
		-U $${POSTGRES_USER:-careplus} \
		-d $${POSTGRES_DB:-careplus} \
		| gzip > "$${DUMP_FILE}"; \
	echo "==> Backup complete: $${DUMP_FILE}"

# ── Status ────────────────────────────────────────────────────────────────────
status:
	@echo "==> Container status:"
	$(COMPOSE) ps
	@echo ""
	@echo "==> Resource usage:"
	docker stats --no-stream --format "table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.NetIO}}"

# ── Cleanup ───────────────────────────────────────────────────────────────────
clean:
	docker system prune -f
