# Security policy

## Reporting a vulnerability

Report suspected vulnerabilities through GitHub private vulnerability reporting on `Fanzzzd/alchemy-aliyun`. Do not open a public issue until a fix or coordinated disclosure is ready.

## Credential and state boundaries

- Supply RAM secrets, database passwords, TLS private keys, and state passphrases as Effect `Redacted` values (`Redacted.make(...)` or `Config.Redacted(...)`) so Alchemy seals them before writing to OSS state.
- `ALIBABA_CLOUD_ENDPOINT_OVERRIDE` is restricted strictly to loopback addresses (`localhost`, `127.0.0.1`, `[::1]`) for local mock testing. Never pass live credentials with an endpoint override.
- `pnpm audit:dependencies` runs in CI and fails on any unreviewed dependency advisory.
