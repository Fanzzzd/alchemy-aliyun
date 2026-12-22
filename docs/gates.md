# Quality gates

Twelve automated gates stand between a change and `main`. CI runs all of them on Node.js 22 and 24. `pnpm run verify` runs all but the dependency audit, which needs the npm registry: `pnpm run audit:dependencies`.

The gates replace something this repository does not have: a live Alibaba Cloud account in CI. No gate deploys to one. They compare the package with the published documentation, and with an emulated account whose signature checks and API tables are independent of `src/`.

The right column describes `@alchemy.run/aws`, the largest provider of Alchemy, so that you can judge the difference. It is what we found on 22 December 2026 in [the source of `2.0.0-beta.88`](https://github.com/alchemy-run/alchemy/tree/2de9f7785a9089e270d93730e3172e7e50094e6c) and in the package on npm. "No step" means that we found none in its pull request workflow, `check.yml`.

| # | Gate | It fails when | `@alchemy.run/aws` |
| --- | --- | --- | --- |
| 1 | Lint and format, `lint` and `format:check` | `oxlint` has any warning, or `oxfmt` would change a file | Both, with type-aware rules and a rule of its own against `any` in the requirements of a layer |
| 2 | Types and build, `check-types` | `tsc` finds an error, an entry of `package.json#exports` has no file, a relative import does not resolve, or two entries load the same module twice | Type check and a check of its `exports` |
| 3 | Completeness and minimal grants, `audit:services` | A resource or binding is not exported, registered or tested. Or a binding asks for more than its one operation on its one target, in any combination of its options | No step. `scripts/audit-service.ts` compares a service with its API to find missing operations, and is run by hand |
| 4 | Wire protocol, `audit:protocol` | A request differs from the documentation in host, version, method, path, parameters or signature, or the request of a binding in a single byte of its body | No step. Requests come from the generated client `@distilled.cloud/aws`, which has a repository of its own |
| 5 | Mutation tests of gates 3 and 4, `test/audit-gates.test.ts` | One of 101 deliberate mistakes in a copy of the repository gets past the audit that should find it | No step |
| 6 | Offline RAM simulator, `RAM.evaluateRamPolicy` | A test deploys or runs a function whose role lacks a permission. The emulated account decides every request with the policies that were really attached | No offline simulator found. It has bindings to the online one of AWS, `SimulateCustomPolicy` |
| 7 | Two time zones, `test:timezones` | Any test fails in `UTC` or in `Asia/Shanghai` | No step |
| 8 | `publint --strict` | The published files and `package.json` disagree | No step. The published package passes it |
| 9 | `attw --pack --profile esm-only` | TypeScript resolves an entry of the package to missing or wrong types | No step |
| 10 | Documentation, `check:docs` | An example in the README, in `docs/` or in `examples/` does not compile against the built package, or [services.md](./services.md) is out of date | Checks its doc comments and generated pages |
| 11 | Packed consumer, `test:tarball` | The tarball holds a file it should not, or a new project cannot import and compile it under `NodeNext` and `Bundler` | A check of what the packages publish |
| 12 | Advisories, `audit:dependencies` | npm knows any advisory for any dependency, whatever its severity | No step |

## What sets some of them apart

### Grants are run, not read (3)

`audit:services` binds every binding to a stand-in host and looks at the statements the host receives. It repeats this with every combination of options that are missing, `undefined`, `false`, `true` or the text `"false"`: 235 calls for 25 bindings. A grant must name full ARNs. With a target that says where it is, the region and the account must be exactly those. A domain with only a name gets the account that deploys, and a DNS binding has to refuse nine targets that are not one domain, such as `*`. `*` as an action or as a whole resource never passes. An API without resources needs a written reason in the source, and no binding uses that exception today.

For comparison, the 3011 binding layers of `@alchemy.run/aws` grant on `Resource: ["*"]` in 268 places. Many AWS actions accept nothing narrower, so this is no count of mistakes. Its repository has no check that tells the two apart.

### Bytes on the wire (4)

`audit:protocol` replaces `fetch` and lets the built package send everything it can: 1374 requests for 205 operations and OSS. Three files that share no code with `src/` judge them:

- [official.mjs](../scripts/lib/official.mjs) holds hosts, versions, methods, paths, parameters and RAM actions from the official API metadata.
- [wire.mjs](../scripts/lib/wire.mjs) checks each signature with an implementation of its own, and unpacks LZ4 and protocol buffers.
- [scenarios.mjs](../scripts/lib/scenarios.mjs) has the expected request of each binding, down to the bytes of its body.

A second implementation matters here. A signer tested only against itself can be wrong in the same way twice.

### Gates that are tested themselves (5)

A check that never fails looks the same as one that works. Each mutation test copies the repository, makes one mistake that still compiles, builds the copy and runs the real command. Examples: a grant on `*`, an option that reacts to the text `"false"`, a wrong API version, a resource that is not registered. The test passes only if the command fails with the expected message. Whoever adds a rule adds its mutation.

### Permissions are enforced in tests (6)

`RAM.evaluateRamPolicy` evaluates policy documents without a network: `Allow` and `Deny`, wildcards, and conditions on text and booleans. What it cannot decide counts as denied. The emulated account uses it for every request that a role or user signs. `test/fullStack.test.ts` deploys the [full-stack example](../examples/fullstack/README.md), then runs its three functions with the sessions of their roles. A missing grant fails there as it would in production. You can use the same function to test policies of your own.

### Types that every resolver finds (2, 9, 11)

All relative imports in `dist/` end in `.js`, in code and in declarations. The declarations of `@alchemy.run/aws` keep the `.ts` of the source, in 5725 of the 7127 `.d.ts` files in `lib/`. The packed consumer test compiles this package from its tarball with both common settings of `moduleResolution`, so a specifier that only works inside the repository is caught.

## What `@alchemy.run/aws` does better

- **Tests against the cloud.** Its repository has 1122 test files for AWS, written for a live account or the Floci emulator. This package has never been deployed to a live account in CI, and an emulated account can only be as right as our reading of the documentation.
- **Breadth.** It covers most of AWS. This package has 44 resources of 12 services.
- **The engine.** Alchemy tests planning, applying and state in the same repository. This package relies on that work and uses the real planner and state codec in its tests.

A first deployment of a resource in your account is therefore worth watching. If something differs from the documentation, please [open an issue](https://github.com/Fanzzzd/alchemy-aliyun/issues) with the operation and the error code.
