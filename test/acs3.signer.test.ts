import { describe, it, expect } from "vitest";
import { Redacted } from "effect";
import { signAcs3Request } from "../src/Protocol/acs3.ts";
const fixture = {
  accessKeyId: "test",
  accessKeySecret: Redacted.make("fixture"),
  securityToken: Redacted.make("token"),
  date: new Date("2026-01-02T03:04:05Z"),
  nonce: "nonce",
  host: "sts.cn-hongkong.aliyuncs.com",
  action: "GetCallerIdentity",
  version: "2015-04-01",
};
describe("ACS3 vectors from independent Python hashlib and hmac", () => {
  it("canonicalizes RPC queries and signs STS credentials", () => {
    const r = signAcs3Request({
      ...fixture,
      method: "GET",
      query: { z: "a b", a: "!*'()" },
    });
    expect(r.canonicalRequest).toBe(
      [
        "GET",
        "/",
        "a=%21%2A%27%28%29&z=a%20b",
        "host:sts.cn-hongkong.aliyuncs.com",
        "x-acs-action:GetCallerIdentity",
        "x-acs-content-sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "x-acs-date:2026-01-02T03:04:05Z",
        "x-acs-security-token:token",
        "x-acs-signature-nonce:nonce",
        "x-acs-version:2015-04-01",
        "",
        "host;x-acs-action;x-acs-content-sha256;x-acs-date;x-acs-security-token;x-acs-signature-nonce;x-acs-version",
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      ].join("\n"),
    );
    expect(r.signature).toBe("bdcf5ac9a556d4f1348dcd9d77f160173f770fdce44e515bbe23dfb8badd6449");
  });
  it("signs ROA JSON and binary payloads", () => {
    const r = signAcs3Request({
      ...fixture,
      method: "POST",
      path: "/2023-03-30/functions",
      host: "123.cn-hongkong.fc.aliyuncs.com",
      action: "CreateFunction",
      version: "2023-03-30",
      headers: { "Content-Type": "application/json" },
      body: '{"test":true}',
    });
    expect(r.signature).toBe("e8895a2999ac6a069e56285e15f0466f6bb13d735501bc266b4d250bb49239a0");
    expect(
      signAcs3Request({
        ...fixture,
        method: "POST",
        body: new Uint8Array([0, 255]),
      }).headers["x-acs-content-sha256"],
    ).toBe("06eb7d6a69ee19e5fbdf749018d3d2abfa04bcbd1365db312eb86dc7169389b8");
  });
});
