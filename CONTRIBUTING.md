# Contributing

## Local setup

Requires Node.js `>= 22.13.0` and `pnpm@10.18.3`.

```bash
pnpm install --frozen-lockfile
pnpm run verify
```

`pnpm run verify` runs `oxlint`, `oxfmt --check`, `tsc` build and typecheck, both audits below, the full Vitest suite in `TZ=UTC` and `TZ=Asia/Shanghai` (against the local mock Alibaba Cloud server), `publint --strict`, `@arethetypeswrong/cli`, documentation import checks, and an isolated tarball consumer smoke test. CI runs the same steps on Node.js 22 and 24.

## Audits

`pnpm run audit:services` reads every directory in `src/` and fails when:

- a `Resource` has no provider with `read`, `reconcile` and `delete`, or is missing from `src/Providers.ts`, its service index, the root export or `package.json#exports`;
- a `Binding.Service` has no `<Name>Http.ts` layer, is not registered, or has no `describe("<Name>")` block with tests;
- a binding grants a wildcard action or every resource. For an API without a resource, put `// audit:service-scoped <reason>` on the line above the grant.

`pnpm run audit:protocol` fails on a relative import without `.js`, a service host or API version that differs from the documented one, `any` in an exported signature, a subpath without built code and types, or a new runtime dependency.

## Adding a binding

1. Declare the contract in `src/<Service>/<Name>.ts` and the layer in `src/<Service>/<Name>Http.ts`. Bind the smallest grant on the resource itself, never on `*`.
2. Export both from `src/<Service>/index.ts` and add the layer to `src/<Service>/bindings.ts`.
3. Teach `test/mockAlibabaCloud.ts` the operation. It evaluates the RAM policies of the caller with `evaluateRamPolicy` and records every decision in `decisions`.
4. Test what the bound function may do and what it may not do. See `permitted` in `test/oss.bindings.test.ts`.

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
