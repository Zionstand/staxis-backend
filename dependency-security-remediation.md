# Production dependency audit — 2026-10-16

Fresh verification on 17 October 2026: both the full graph and production graph report zero advisories. Raw responses are `dependency-audit-all-verified-2026-10-17.json` and `dependency-audit-prod-verified-2026-10-17.json`. The application and tooling verification results are recorded in `nextSteps.md`; deployment checks remain in `SECURITY_ROLLOUT.md` and `PAYMENT_ROLLOUT.md`.

The user authorized sending dependency metadata to the public npm registry. `pnpm audit --prod --json` completed against that registry. This checks published dependency advisories, not deployed configuration or application exploitability.

| Measurement | Before | After |
| --- | ---: | ---: |
| Advisory records | 125 | 0 |
| Distinct affected package names | 21 | 0 |
| Critical / high / moderate / low records | 1 / 33 / 81 / 10 | 0 / 0 / 0 / 0 |
| Audited dependency entries | 416 | 401 |

Evidence: `dependency-audit-2026-10-16.json` is the original response; `dependency-audit-2026-10-16.summary.json` contains normalized advisory names, paths, patch ranges and source URLs. `dependency-audit-after-2026-10-16.json` records the intermediate 51 advisories. `dependency-audit-final-2026-10-16.json` records the clean final graph and exit status was 0. Counts describe advisory records, not confirmed exploitable vulnerabilities or affected applications.

## Changes

Updated within the existing major versions: Nest common/core/platform-express/testing to 11.2.7; Prisma client/adapters/CLI together to 7.10.1; AWS S3 SDK to 3.1152.0; Express to 5.3.0; Multer to 2.4.0; ws to 8.22.0. Registry metadata verified those versions before installation. The lockfile includes compatible transitive fixes.

Two scoped overrides resolve the remaining HTTP client advisories: `node-mailjet>axios` at 1.20.0 and `expo-server-sdk>undici` at 7.29.1. These satisfy the installed consumers' declared ranges (`^1.12.0` and `^7.2.0`). Axios supplies patched form-data and follow-redirects dependencies. Keep these overrides until future consumer updates provide an equally safe graph; re-audit before removing them.

The initial critical [proxy-addr advisory](https://github.com/jshttp/proxy-addr/security/advisories/GHSA-jqcg-44mw-7w3h) affects malformed IPv4-mapped IPv6 trust CIDRs. The source reads `TRUSTED_PROXY_CIDRS`, so deployment configuration still needs review; no deployed values were inspected. The patched dependency is now resolved. Multer's [upload denial-of-service advisory](https://github.com/expressjs/multer/security/advisories/GHSA-xf7r-hgr6-v32p) is relevant to the file interceptors in the upload controller; the updated version also covers the later advisories captured in the original audit.

No major framework upgrade, live database operation, deployment, or force audit fix was performed. Prisma client generation completed locally. Full application verification is recorded in the corresponding nextSteps.md snapshot.

## Full graph follow-up — 16 October 2026

The earlier production-only result did not cover the entire installed tree. A fresh unfiltered `pnpm audit --json` found **67 advisory records: 3 critical, 39 high, 23 moderate, 2 low** across the build/test/lint graph. This graph matters operationally because the current Dockerfile copies builder node_modules, including development tools, into the runtime image.

`pnpm update --dev --ignore-scripts` updated the existing compatible major ranges and their transitive dependencies. This removed the vulnerable Handlebars, serialization, URI, glob, YAML, and other tooling paths without adding custom replacements. In particular, braces/micromatch and serialize-javascript disappeared from the resolved backend graph. No braces backport is required here.

The remaining moderate [sprintf-js advisory](https://github.com/advisories/GHSA-hp3w-g68c-fv3c) had no patched release and entered only through `@istanbuljs/load-nyc-config > js-yaml@3 > argparse@1`. A parent-scoped override now resolves **`@istanbuljs/load-nyc-config>js-yaml` to 4.3.2**, removing the unused legacy command-line parser chain. The actual consumer calls `load()`, retained in v4. The [upstream migration guide](https://github.com/nodeca/js-yaml/blob/4.1.0/migrate_v3_to_v4.md) documents the relevant behavior changes: unsafe JavaScript YAML tags are no longer accepted, and certain unquoted leading-zero values parse differently. The repository has no NYC YAML configuration depending on those legacy features.

`scripts/check-tooling-dependencies.test.cjs` follows the actual installed Jest/NYC consumer chain. Its three checks prove ordinary YAML, aliases, inherited configurations and exclusion lists still work; obsolete JavaScript tags are rejected; and the NYC parser no longer resolves sprintf-js. The two new safety expectations failed before the override and all three pass afterward. Run them with `pnpm run test:dependencies`. Retain this scoped override until the NYC consumer updates its supported parser; do not replace every js-yaml consumer indiscriminately.

Current registry evidence:

| Scope | Critical | High | Moderate | Low | Audited entries |
| --- | ---: | ---: | ---: | ---: | ---: |
| Full graph before | 3 | 39 | 23 | 2 | 953 |
| Full graph after compatible update | 0 | 0 | 1 | 0 | 950 |
| Full graph final | 0 | 0 | 0 | 0 | 947 |
| Production final | 0 | 0 | 0 | 0 | 402 |

Raw responses are `dependency-audit-all-current-2026-10-16.json`, `dependency-audit-all-after-update-2026-10-16.json`, `dependency-audit-all-final-2026-10-16.json`, and `dependency-audit-prod-followup-2026-10-16.json`. Both final audit commands exited 0; neither response contains muted advisories. The devDependencies count field returned by this registry API is 0 even for the full graph; the unfiltered command and paths, not that field, establish scope.

Versions and manifests were checked against the [npm registry](https://registry.npmjs.org/js-yaml/4.3.2) before the override. No audit ignore list, fake package version, or forced major framework migration was used. ESLint remains on the existing major and emits its upstream support notice; a major lint-tool migration is separate from a clean advisory scan. Audit success is not a guarantee about application logic or deployed configuration.
