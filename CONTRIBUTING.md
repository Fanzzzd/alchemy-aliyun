# Contributing

## Local setup

Requires Node.js `>= 22.13.0` and `pnpm@10.18.3`.

```bash
pnpm install --frozen-lockfile
pnpm run verify
```

`pnpm run verify` runs `oxlint`, `oxfmt --check`, `tsc` build and typecheck, the full Vitest suite (against the local mock Alibaba Cloud server), `publint --strict`, `@arethetypeswrong/cli`, documentation import checks, and an isolated tarball consumer smoke test.

## Protocol parity rules

- Validate wire payloads, response schemas, error codes, and retry rules against official Alibaba Cloud OpenAPI documentation or SDK models, not only against the local mock server.
- Keep `test/mockAlibabaCloud.ts` strict about real service constraints (for example: rejecting combined RDS disk and serverless scaling modifications, enforcing `x-oss-forbid-overwrite`, and validating ACS3/OSS4 signatures).
- Never commit live Alibaba Cloud credentials or production endpoints.

## Releases

### One-time npm Trusted Publishing bootstrap

npm OIDC trusted publishing requires the package to exist on npm first:

1. From a clean build on `main`, publish the initial `0.1.0` release once with a maintainer npm account (`npm login && pnpm publish --access public`).
2. In npm package settings (`https://www.npmjs.com/package/alchemy-aliyun/access`), add a **Trusted Publisher** for GitHub Actions: owner `Fanzzzd`, repository `alchemy-aliyun`, workflow filename `release.yml`.
3. In GitHub repository Settings -> Secrets and variables -> Actions -> Variables, set `NPM_TRUSTED_PUBLISHING_ENABLED=true`.

### Ongoing releases

Add a changeset for user-facing changes:

```bash
pnpm changeset
```

Once `NPM_TRUSTED_PUBLISHING_ENABLED=true` is set, merging to `main` runs the verify job and opens or updates the `Version Packages` PR. Merging that PR publishes `alchemy-aliyun` to npm through OIDC trusted publishing with provenance (no `NPM_TOKEN` required). You can also trigger `.github/workflows/release.yml` manually via `workflow_dispatch`.
