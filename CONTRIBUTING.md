# Contributing

## Local setup

Requires Node.js `>= 22.13.0` and `pnpm@10.18.3`.

```bash
pnpm install --frozen-lockfile
pnpm run verify
```

`pnpm run verify` runs `oxlint`, `oxfmt --check`, `tsc` build and typecheck, both audits below, the full Vitest suite in `TZ=UTC` and `TZ=Asia/Shanghai` (against the local mock Alibaba Cloud server), `publint --strict`, `@arethetypeswrong/cli`, documentation checks, and an isolated tarball consumer smoke test. CI runs the same steps on Node.js 22 and 24, and `pnpm run audit:dependencies`. [docs/gates.md](./docs/gates.md) explains each gate.

## Audits

Both audits run the built package, and treat anything they cannot read as a problem.

`pnpm run audit:services` compares what `src/` declares, what `dist/` exports and what `src/Providers.ts` registers. It fails when:

- a resource or binding is missing from one of the three, or from `package.json#exports`;
- a resource has no `read`, `reconcile` or `delete`, or no active test with an `expect` uses it. `test/exports.test.ts` does not count, because it only compares exports;
- a binding has no `<Name>Http.ts` layer, or no active test in `describe("<Name>")`;
- a binding asks for a wildcard action or for more than the resource it is bound to. The audit binds each one to a stand-in host and checks the statements the host gets. It does so with the targets as the only arguments, with `undefined` in the place of the options, and with every combination of options that are missing, `undefined`, `false`, `true` or the text `"false"`;
- a grant is on another region or account than its target. The audit repeats all of these calls for a target with its resource name, whose grant must name exactly that region and account. A target with nothing but a name must get `*` for both. OSS names are global, so they always get `*`. AliDNS has no regions, so its names leave that field empty, and a domain with nothing but a name must get the account that deploys;
- a DNS binding takes a target that is not one domain, such as `*`, `*.example.com` or an `arn` with a wildcard. The audit tries nine of them, and each has to fail before there is a grant;
- a binding to KMS, Message Service, Log Service, Container Registry or DNS asks for an action that its requests in `scripts/lib/scenarios.mjs` do not need, or leaves out one that they do. A secret is also tried with a key of its own, which adds one permission on exactly that key;
- an option of a binding does something without being `true`. Compare it with `=== true`, so that `"false"` from an environment variable grants nothing;
- a grant is not written as plain literals in the `<Name>Http.ts` file, even when its value would be fine. For an API without a resource, put `// audit:service-scoped <reason>` on the line above the grant.

`pnpm run audit:protocol` replaces `fetch`, lets the package send every operation it has, and compares host, API version, method, path and signature of each request with the documentation. A signature has to be valid at the time its request was captured, not when the audit gets to it. Every call of a binding must send exactly the one request that `scripts/lib/scenarios.mjs` writes down for it, with its operation, method, bucket, path, query, headers and body, byte for byte. Every resource outside RAM and RDS must send the operations listed there and no others. All but those of FC and OSS must also send the listed bodies. `Aliyun.Secrets` has a scenario too. An operation of KMS, CAS, CR, VPC, ECS, KVStore or DNS that no scenario sends is a problem, and so is a parameter that the documentation of an operation does not have. The audit also fails on an operation whose name is not a plain literal, one that no request covers, a relative import without `.js`, `any` in an exported signature, a subpath without built code and types, or a new runtime dependency.

The documentation is in `scripts/lib/official.mjs`, the signature check in `scripts/lib/wire.mjs`, and a working copy of KMS, MNS, SLS, CAS and CR in `scripts/lib/services.mjs`, with VPC, KVStore and DNS in `scripts/lib/network.mjs`. The mock account uses the same files. They share no code with `src/`, so never copy a value from there. When you call a new API, take its row from the official metadata linked in the file, and add a scenario to `scripts/lib/scenarios.mjs` unless it belongs to one of the other RPC services. Write the expected request from the documentation of the operation, not from what the audit reports.

`docs/services.md` is generated from the built package and `scripts/lib/official.mjs`. Run `pnpm run docs:services` after you add a resource, a binding or an operation, or change the doc comment of a resource. `pnpm run check:docs` fails when the file is out of date. It also compiles every `ts` block in the Markdown files.

`test/audit-gates.test.ts` breaks a copy of the repository in one way at a time and runs the real commands on it. Add a case when you add a rule.

## Adding a binding

1. Declare the contract in `src/<Service>/<Name>.ts` and the layer in `src/<Service>/<Name>Http.ts`. Bind the smallest grant on the resource itself, never on `*`. Put a permission that only some callers need behind an option that is off by default.
2. Export both from `src/<Service>/index.ts` and add the layer to `src/<Service>/bindings.ts`.
3. Teach `test/mockAlibabaCloud.ts` the operation, or `scripts/lib/services.mjs` or `scripts/lib/network.mjs` if the service is there. It evaluates the RAM policies of the caller with `evaluateRamPolicy` and records every decision in `decisions`.
4. Test what the bound function may do and what it may not do. See `permitted` in `test/oss.bindings.test.ts` and `permittedIn` in `test/world.ts`.

## Protocol parity rules

- Validate wire payloads, response schemas, error codes, and retry rules against official Alibaba Cloud OpenAPI documentation or SDK models, not only against the local mock server.
- Keep `test/mockAlibabaCloud.ts` strict about real service constraints (for example: rejecting combined RDS disk and serverless scaling modifications, enforcing `x-oss-forbid-overwrite`, and validating ACS3, OSS4, MNS and SLS signatures).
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

`CHANGELOG.md` collects what is on `main` under `## Unreleased`. The `Version Packages` PR writes the same changes under the new version, so remove the section there.

Once `NPM_TRUSTED_PUBLISHING_ENABLED=true` is set, merging to `main` runs the verify job and opens or updates the `Version Packages` PR. Merging that PR publishes `alchemy-aliyun` to npm through OIDC trusted publishing with provenance (no `NPM_TOKEN` required). You can also trigger `.github/workflows/release.yml` manually via `workflow_dispatch`.
