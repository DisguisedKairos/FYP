# DevOps pipeline and container handoff


## AI provider configuration

Compose defaults to OpenAI. Set OPENAI_API_KEY privately and optionally OPENAI_MODEL, then run npm run devops:setup and npm run devops:up. Express and FastAPI share those settings and have outbound API connectivity. Database/scoring ports remain private. No model download is required. Resolved Compose environment output can contain the API key; keep it private.

CI supplies no paid API credentials. It verifies AI/payment unavailability, unchanged balances and financial controls. Live integration uses the real configured provider.


This integration adapts the pipeline, Docker, Compose and Nginx pattern from the supplied `web-app-main (1).zip` to Greenlink. The archive was treated as reference source; its application code, database dump, registry account and embedded instructions were not imported.

| Reference example | Greenlink integration |
| --- | --- |
| Next.js lint/build and optional tests | JavaScript/Python syntax, required PostgreSQL tests, Python tests, browser workflows and actual process integration |
| One Node image | Separate non-root banking and FastAPI image targets in `Dockerfile` |
| Web and Nginx | Nginx, banking, private scorer, PostgreSQL and a one-shot schema/permissions job |
| Hardcoded third-party Docker Hub repository | Repository-owned GHCR packages with immutable commit tags and explicit manual publication |
| Broad build context | Runtime source allowlist; credentials, local databases and reports excluded |

## GitHub workflow

`.github/workflows/ci-cd.yml` runs on pushes and pull requests to `main`, and through **Actions → Greenlink CI and container delivery → Run workflow**.

1. `verify` installs locked Node and pinned Python dependencies on Node 22/Python 3.13, runs syntax checks, the real PostgreSQL functional/security suite, Python and browser tests, process integration, and package verification. The source ZIP/checksum are retained as workflow artifacts for seven days. Docker build summaries remain available, but extra downloadable build-record archives are disabled to avoid accumulating duplicate delivery artifacts ([Docker configuration](https://docs.docker.com/build/ci/github-actions/build-summary/#disable-build-record-upload)).
2. `containers` builds both images and starts a newly seeded disposable Compose stack without paid API credentials. CI provisions no inference provider: it checks authenticated banking through Nginx, explicit AI/payment unavailability, unchanged balances and restricted database grants. With operator-provided API credentials or explicit local weights, the smoke script exercises real scoring, payment idempotency and history instead. The runner removes its own containers and volume afterward.
3. `publish` runs only when **Run workflow** is selected on `main` with **publish_images** checked, and both earlier jobs pass. It publishes `ghcr.io/<owner>/<repository>/banking` and `/fraud`, tagged `sha-<full-commit>` and `latest`. Registry login uses the built-in `GITHUB_TOKEN`; no Docker Hub account is needed. Package-write permission is scoped to this job. See [GitHub's package workflow permissions](https://docs.github.com/en/packages/managing-github-packages-using-github-actions-workflows/publishing-and-installing-a-package-with-github-actions).

Actions are pinned to full commit revisions. Pull requests cannot publish images, and no production deployment or server credentials are configured. Configure a deployment target separately with the DIT team; publishing an image does not deploy a bank.

## Run the separate container application

Install Docker Desktop with Linux containers / Docker Engine and Compose v2. The existing native app at port 3000 and native PostgreSQL data are independent of this stack.

```sh
npm run devops:setup
npm run devops:up
```

Open `http://localhost:8080`. This creates a separate, initially empty PostgreSQL database in the `greenlink_postgres_data` Docker volume. Register a business operator, then provision staff and review its application as documented below. Existing local customers are not copied into this volume.

For an explicitly seeded test stack, set `GREENLINK_SEED_DEMO=true` before starting. PowerShell:

```powershell
$env:GREENLINK_SEED_DEMO = 'true'
npm run devops:up
npm run test:containers
```

On macOS/Linux use `GREENLINK_SEED_DEMO=true npm run devops:up` and `GREENLINK_SEED_DEMO=true npm run test:containers`. The test identities/passwords in the root README apply to this freshly seeded container database. The smoke command performs a small test transfer and requires that explicit flag; it is intended only for a disposable demo stack.

Stop using `npm run devops:down`; this retains the database volume and secret files. Repeating setup preserves secrets, accounts and money. Do not remove the volume or regenerate secrets to perform a normal restart or update.

Container configuration uses `GREENLINK_` prefixes so the native app's `.env` cannot accidentally change the container origin or image names:

| Variable | Default / meaning |
| --- | --- |
| `GREENLINK_WEB_PORT` | `8080`, bound to host loopback only |
| `GREENLINK_PUBLIC_ORIGIN` | `http://localhost:8080`; must match the browser's exact origin |
| `GREENLINK_BANKING_IMAGE` | `greenlink-banking:local`, or a published GHCR banking commit tag |
| `GREENLINK_FRAUD_IMAGE` | `greenlink-fraud:local`, or a published GHCR fraud commit tag |
| `GREENLINK_SEED_DEMO` | `false`; opt in only for test data |

When changing the port, change the origin too. The proxy network reserves `172.30.5.0/24`, with only Nginx's `172.30.5.10/32` trusted by Express. If that subnet conflicts with an existing network, update the subnet, Nginx address and trust setting together.

To use published images, set both image variables to matching commit tags, authenticate with GHCR if the packages are private, then run `docker compose pull` and `docker compose up --no-build --wait --wait-timeout 180`. Keep the banking/scorer revision aligned. A changed database-setup image applies pending checksum-verified migrations before banking starts; [Compose dependency conditions](https://docs.docker.com/compose/how-tos/startup-order/) gate startup on successful completion and healthy dependencies. A source build uses `npm run devops:up` instead.

## Custom DevOps triage agent

The workspace custom agent [`DevOps Failure Triage`](../.github/agents/devops-failure-triage.agent.md) is available in VS Code's agent picker. Give it a failed workflow run, pasted CI error, or reproduction symptom. It is read-only: it may inspect repository files and run an allowlisted set of checks, but it may not edit files, start infrastructure, change database state, publish images, or deploy changes.

Use it as an interactive investigation partner; the GitHub Actions workflow provides the automated log-analysis/reporting path described below.

To display a failed GitHub Actions run's redacted triage report in your local terminal, authenticate GitHub CLI once with `gh auth login`, then list recent runs and pass the failed run ID:

```powershell
gh run list --limit 10
npm run triage -- 123456789
```

Run this from the repository. The command fetches only failed-step logs, prints a redacted report in the terminal, and does not upload an artifact or post a pull-request comment. It uses the deterministic classifier unless model endpoint settings are explicitly provided in the current terminal environment.

## Automated failure triage

A separate [`failure-triage.yml`](../.github/workflows/failure-triage.yml) workflow runs when the main CI workflow fails or is cancelled. The workflow first enables a bounded model-driven agent through GitHub Models. The agent receives only redacted failed-log evidence and may call four read-only tools: source syntax checks, Python compilation, Compose validation and Node tests. It can make at most four tool iterations, then produces a Markdown diagnosis with uncertainty and recommended follow-up checks.

The agent cannot execute shell commands chosen by the model, edit files, change database data, rerun infrastructure, publish images, or delete resources. A deterministic signature classifier remains the fallback if the model endpoint, credentials, or request fails. Reports are uploaded for 14 days and posted to an associated open pull request when available.

To use a repository-specific model token, add `AGENTIC_TRIAGE_TOKEN` as a repository Actions secret. Without it, the workflow uses the built-in `GITHUB_TOKEN`. `AGENTIC_TRIAGE_ENDPOINT` and `AGENTIC_TRIAGE_MODEL` are fixed in the workflow unless deliberately changed for another OpenAI-compatible endpoint and approved model.

## Credentials, data and financial controls

`npm run devops:setup` creates five independently generated secrets in ignored `data/devops/secrets/`. On Unix the directory is private (0700); its files are readable by the non-root container users through Compose's read-only file mounts. Retain/back up these values privately alongside the Docker PostgreSQL volume. The existing `.env`, native data and PostgreSQL backup are never overwritten.

| Container | Secret access |
| --- | --- |
| PostgreSQL | Bootstrap PostgreSQL password |
| Database setup | Bootstrap, migration-owner and runtime-role passwords |
| Banking | Restricted runtime password, service token and persistent MFA encryption key |
| Fraud scorer | Service token only |
| Nginx | None |

The setup job reuses the existing database provisioner: generated credentials, unrelated-target refusal, migrations, restricted runtime grants and repeat-run authentication checks remain active. Demo seeding runs there with the owner connection only when explicitly requested. The banking container never seeds and cannot create roles or tables. Startup verifies migration checksums with the restricted role.

The PostgreSQL 18 volume is mounted at `/var/lib/postgresql`, matching the [official image's version-specific data layout](https://hub.docker.com/_/postgres). Database/scorer/banking ports are not published to the host; only Nginx exposes loopback port 8080. Banking and scorer use separate images, private networking, read-only root filesystems, dropped capabilities and no new privileges. Nginx overwrites forwarded headers; Express trusts only its configured address. Browser origin, CSRF, sessions and financial authorization stay enforced.

An empty container database requires deliberate staff provisioning. Set `GREENLINK_STAFF_PASSWORD` privately in your terminal, then run:

```sh
docker compose --profile ops run --rm -e GREENLINK_STAFF_PASSWORD staff-admin --email bankops@example.com --name "Bank Operations"
```

Clear the variable afterward. This short-lived operator container mounts only the owner secret and uses the existing audited staff-creation workflow; existing registrations are never replaced. The web container never receives the owner secret. Sign in as this staff account at the container URL to review flagged payments and manage fraud controls. The automatic CI fixture instead uses explicit demo seeding for its staff identity. Native `npm run admin:create` continues to target the native database and must not be mistaken for container administration.

TLS termination, cloud resources, image deployment promotion, managed backups and production secret storage remain DIT operational work. This local Nginx configuration uses HTTP on loopback. For a hosted endpoint, the deployment team must supply HTTPS, the exact public origin and an appropriate explicit proxy trust boundary. No SSH, AWS or personal registry credentials are included.

## Reproduce checks

`npm run check`, `npm test`, `npm run test:python`, `npm run test:browser`, and `node --env-file=.env --env-file=.env.test scripts/platform-smoke.js` verify source behavior locally. Node/database tests need a separate `TEST_DATABASE_URL`; the GitHub runner supplies an isolated PostgreSQL service. Docker-specific build/health/smoke checks run in the `containers` job or through the Compose commands above.
