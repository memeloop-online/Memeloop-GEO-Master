# Memeloop GEO

Memeloop GEO is an independently implemented platform for the full Generative
Engine Optimization lifecycle: governed enterprise knowledge, baseline
measurement, strategy, content, automated checks, channel publication,
verification, and continuous re-measurement.

The repository is a pnpm/Rust monorepo. The current implementation includes
the shared platform foundation, atomic project start, the first enterprise
knowledge vertical slice, and the P00 AI workbench foundation.

## Project documentation

- [Release roadmap](docs/releases.md) and [milestones](https://github.com/memeloop-online/Memeloop-GEO-Master/milestones)
  track the path to 1.0.0. Run `pnpm version:check` to verify all packages.
- [`docs/product-plan-v1.md`](docs/product-plan-v1.md) is the complete product
  and engineering specification.
- [`docs/TODO.md`](docs/TODO.md) contains only unfinished work and current
  acceptance targets.
- [`docs/WORKLOG.md`](docs/WORKLOG.md) records completed work, verification,
  constraints, and technical decisions.
- [`docs/HANDOFF.md`](docs/HANDOFF.md) is the standalone engineering handoff
  for continuing without prior conversation context.

## Local development

Prerequisites: Docker Desktop with Compose, Node.js 22 or newer with Corepack,
pnpm 10, and a Rust toolchain compatible with Rust 1.96 or newer.

```powershell
Copy-Item .env.example .env
docker compose up -d
docker compose ps
pnpm install
```

The local dependency endpoints are PostgreSQL on `localhost:5432`, NATS
JetStream on `localhost:4222` (monitoring on `8222`), Redis on `localhost:6379`,
and MinIO on `localhost:9000` (console on `9001`). The matching application
variables are documented in [`.env.example`](.env.example).

PDF text imports use an optional isolated parser; see
[`docs/pdf-import.md`](docs/pdf-import.md) for the Compose profile, reusable
Java 21 CI artifact, page-level evidence and current limitations.

Once the frontend and Rust workspaces are present, use the root commands:

```powershell
$env:GEO_DEV_PASSWORD = "choose-a-local-password"
cargo run -p geo-app
```

In a second terminal, start the browser application. Vite keeps the browser
same-origin and proxies `/api` to the loopback API:

```powershell
pnpm --dir apps/web dev
```

Run the verification suites with:

```powershell
pnpm format:check
pnpm typecheck
pnpm test
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --all-targets
```

### Windows V8 CI artifact

Windows native CI verifies the pinned `rusty_v8` archive in a clean Cargo cache.
Changes to `Cargo.lock`, the V8 restore scripts or the CI workflow publish
the archive for seven days on main and one day on pull requests to main.
Manual CI runs always publish it for seven days. To reuse an available main
archive with the same V8 version:

```powershell
$repository = "memeloop-online/Memeloop-GEO-Master"
$artifact = gh api "repos/$repository/actions/artifacts?per_page=100" --paginate --jq '.artifacts[] | select(.expired == false and .workflow_run.head_branch == "main" and .workflow_run.head_repository_id == .workflow_run.repository_id and .name == ("rusty-v8-msvc-" + .workflow_run.head_sha)) | [.workflow_run.id, .name] | @tsv' |
  Select-Object -First 1
if (-not $artifact) { throw "Run CI manually to publish a fresh archive." }
$runId, $name = $artifact -split "`t"
$download = Join-Path (Get-Location) ".artifacts\$name"
gh run download $runId --repo $repository --name $name --dir $download
if ($LASTEXITCODE -ne 0) { throw "Select an available V8 archive." }
$version = (Get-Content (Join-Path $download "v8-version.txt") -Raw).Trim()
if ((Get-Content Cargo.lock -Raw) -notmatch ('(?m)^name = "v8"\r?\nversion = "' + [regex]::Escape($version) + '"\r?$')) {
  throw "Select a build matching the V8 version in Cargo.lock."
}
& ./scripts/fetch-v8-artifact.ps1 -ArtifactDirectory $download
cargo check --workspace
```

For another V8 version, select the matching dependency PR or run CI manually
on the branch. Download its `rusty-v8-msvc-*` artifact, set `$download` to the
extracted directory and resume at `$version`.

The restore script verifies every archive against `rusty_v8.sha256`, requires
`x86_64-pc-windows-msvc`, and copies only verified `.lib.gz` files to
`$env:CARGO_HOME\.rusty_v8` (or the default Cargo home). Linux bundle artifacts
are deliberately rejected and must never be used as a Windows V8 cache.
The artifact is uploaded only after download and restore verification succeed;
it remains usable when a separate Linux check or subsequent test fails.

Stop local dependencies with `docker compose down`. Named volumes retain local
data; remove them only when an intentional clean reset is required:
`docker compose down --volumes`.

## Security and deployment boundary

`compose.yaml` is intentionally for a single developer machine. Its sample
credentials, exposed ports, and storage settings are not suitable for any
shared, staging, or production environment. Production deployments use
dedicated or explicitly isolated PostgreSQL, Redis, NATS, and S3 resources;
secrets are injected through the deployment secret manager and never exposed to
the browser, logs, or messages.

## License

This project is licensed under the [Apache License 2.0](LICENSE). See
[CONTRIBUTING.md](CONTRIBUTING.md) before submitting a contribution.
