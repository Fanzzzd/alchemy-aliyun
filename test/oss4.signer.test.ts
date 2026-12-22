import { it, expect } from "vitest";
import { Redacted } from "effect";
import { signOss4Request } from "../src/Protocol/oss4.ts";
import { deleteObjects, parseXml } from "../src/Protocol/xml.ts";
it("derives the OSS4 signing key and signs an escaped bucket resource", () => {
  const r = signOss4Request({
    method: "GET",
    accessKeyId: "test",
    accessKeySecret: Redacted.make("fixture"),
    securityToken: Redacted.make("token"),
    date: new Date("2026-01-02T03:04:05Z"),
    bucket: "test-bucket",
    region: "cn-hongkong",
    key: "a b/!",
    query: { prefix: "&", acl: "" },
    unsigned: true,
  });
  expect(r.url).toBe("https://test-bucket.oss-cn-hongkong.aliyuncs.com/a%20b/%21?acl&prefix=%26");
  expect(r.canonicalRequest).toBe(
    "GET\n/test-bucket/a%20b/%21\nacl&prefix=%26\nx-oss-content-sha256:UNSIGNED-PAYLOAD\nx-oss-date:20260102T030405Z\nx-oss-security-token:token\n\n\nUNSIGNED-PAYLOAD",
  );
  expect(r.headers.authorization).toBe(
    "OSS4-HMAC-SHA256 Credential=test/20260102/cn-hongkong/oss/aliyun_v4_request,Signature=b231877d9d90e61ba4c55ff9a8108662a99695d68353f0293b4716b118854581",
  );
});
it("escapes XML text and rejects DTDs", () => {
  const key = "</Key>&'\"<Object>";
  expect(parseXml(deleteObjects([key]))).toEqual({
    Delete: { Quiet: "false", Object: { Key: key } },
  });
  expect(() => parseXml("<!DOCTYPE a><a/>")).toThrow();
});
