# STAXIS Platform — Phase 3 Unified Merge Architecture Blueprint

> **Status:** Approved Architecture Blueprint (Target Milestone after Phase 1 & 2 Hardening PRs merge).
> **Shared Reference:** Kept in-repo so Claude Code, Antigravity, and human engineers share the exact target architecture and migration sequencing without context drift.

## Target Unified Stack

| Layer | Canonical Choice | Supersedes |
|---|---|---|
| **Frontend** | `Staxis-Frontend` (Next.js App Router + `pnpm` + HttpOnly cookies + TanStack Query + STAXIS Fraunces/Inter/JetBrains Mono & OKLCH tokens) | `staxis-portal-frontend` (Vite SPA + `localStorage` JWT) |
| **Backend** | `staxis-backend` (NestJS 11 + Prisma 7 + versioned SQL migrations) | `staxis-portal-backend` (Fastify 5 + Drizzle) |
| **Database** | Single paid NeonDB PostgreSQL instance | Two separate NeonDB instances |
| **Email Vendor** | **Resend** (idempotency keys, HTML escaping, 15s timeout) | Mailjet |
| **Payments** | Unified `BigInt` kobo ledger supporting **Paystack + Flutterwave + Bank Transfer** | Dual billing engines (`Float` on Main vs `BigInt` on Portal) |
| **Support Desk** | Portal's ITIL Support Engine (`SR-1001+`, SLA tracking, internal notes, AI triage/actions) | Main's basic `Ticket` module |
| **Admin Auth & RBAC** | HttpOnly cookies + **Mandatory Admin TOTP MFA** (`AES-256-GCM` + `MFA_ENCRYPTION_KEY`) + **4-tier RBAC (`OWNER` / `ADMIN` / `SUPPORT` / `VIEWER`)** + append-only `admin_audit_log` triggers | Main's password-only 3-position admin auth; Portal's `localStorage` Bearer JWT + 60s SSO handoff |

## Sequenced Zero-Downtime Milestones (Strangler Pattern)

### M3.1 — Single NeonDB & Money Ledger Normalization
1. Convert `staxis-backend`'s `Float` money columns (`Plan`, `Bundle`, `Invoice`, `Transaction`, `ServiceOrder`, `ServiceRequest`, `Company`) to `BigInt` kobo using expand-contract Prisma migrations (add `*Minor BigInt`, backfill `ROUND(val * 100)`, dual-write, switch reads, drop `Float`).
2. Move Portal's Drizzle tables into a dedicated `portal` Postgres schema inside the **same NeonDB project** (`pg_dump --schema`) and link `portal.clients.external_company_id` → `public."Company".id`.
3. Decompose monolithic `src/payment/payment.service.ts` (3k+ LOC) into focused domain services before adding Portal billing/Flutterwave logic. **Done (P3-01).**

### M3.2 — Unified Identity, Admin TOTP MFA & 4-Tier RBAC
1. Port Portal's `argon2id` password hashing (lazy upgrade from `bcrypt` on login), RFC 6238 TOTP MFA (`AES-256-GCM` with `MFA_ENCRYPTION_KEY`), hashed recovery codes, and `ServiceAgreementAcceptance` gate into `staxis-backend`.
2. Migrate `AdminPosition` (`SUPER_ADMIN` / `ADMIN` / `MODERATOR`) → unified 4-tier RBAC (`OWNER` / `ADMIN` / `SUPPORT` / `VIEWER`) with append-only Postgres triggers on `admin_audit_log`.
3. Retire the 60-second SSO fragment handoff once both workspaces share one HttpOnly cookie session.

### M3.3 — Single Email Provider (Resend) & Dual-Processor Payments
1. Replace Mailjet in `staxis-backend`'s `MailService` with Portal's Resend client adapter.
2. Port Portal's Flutterwave checkout/webhook verification + package/renewal invoicing engine into `PaymentModule` and `PaymentReconciliationModule`.

### M3.4 — Port Managed Infrastructure & Unified ITIL Support Desk
1. Port Portal's `SR-1001+` ITIL Support module (SLA targets, internal notes, recurring problems, AI triage/action proposals with client consent & DB-locked budget) into `staxis-backend`; migrate legacy Main `Ticket` rows into the unified tables.
2. Port Portal's `Services`, `Providers`, `Monitors`, `Changes`, `Commitments`, `ServiceLevels`, and `Encrypted R2 Backups` into modular NestJS modules — strictly preserving **off-DB external network I/O** (never holding Postgres connections open during UptimeRobot/TLS/RDAP/DNS/PageSpeed probes) and hex-safe IPv6 SSRF protection.

### M3.5 — Unified Next.js UI & Portal Sunset
1. Adopt `@tanstack/react-query` in `Staxis-Frontend` and port Portal's Client views (`Domains & Hosting`, `Monitoring`, `Changes`, `SLA Plan`) and Admin views (`Renewals`, `Service Requests`, `Monitors`, `Changes`, `Commitments`, `AI Quality`, `Providers`, `Backups`) natively into `StaxisShell`.
2. Configure 301 redirects from legacy Portal URLs to unified `staxis.zionstand.com` routes, verify for 2 weeks, and decommission the standalone Portal Render service & Vercel project.
