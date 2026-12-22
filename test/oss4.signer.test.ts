import { describe, it, expect } from "vitest";
import { Redacted } from "effect";
import { AliyunValidationError } from "../src/Errors.ts";
import {
  MAX_PRESIGN_SECONDS,
  presignOss4Url,
  signOss4Request,
  type PresignOss4Request,
} from "../src/Protocol/oss4.ts";
import { sha256 } from "../src/Protocol/common.ts";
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

describe("presignOss4Url", () => {
  const request: PresignOss4Request = {
    method: "GET",
    accessKeyId: "test",
    accessKeySecret: Redacted.make("fixture"),
    bucket: "test-bucket",
    region: "cn-hongkong",
    key: "a b/!",
    date: new Date("2026-01-02T03:04:05Z"),
    expiresIn: 600,
  };

  // Signatures published with the official OSS Go SDK v2 (signer_test.go).
  describe("official SDK vectors", () => {
    const vector = {
      method: "PUT",
      accessKeyId: "ak",
      accessKeySecret: Redacted.make("sk"),
      bucket: "bucket",
      region: "cn-hangzhou",
      key: "1234+-/123/1.txt",
      headers: {
        "x-oss-head1": "value",
        abc: "value",
        ZAbc: "value",
        XYZ: "value",
        "content-type": "application/octet-stream",
      },
      query: {
        param1: "value1",
        "+param1": "value3",
        "|param1": "value4",
        "+param2": "",
        "|param2": "",
        param2: "",
      },
      expiresIn: 599,
    } satisfies Partial<PresignOss4Request>;
    it("signs without additional headers", () => {
      const r = presignOss4Url({
        ...vector,
        date: new Date(1702781677_000),
        additionalHeaders: [],
      });
      expect(r.signature).toBe("a39966c61718be0d5b14e668088b3fa07601033f6518ac7b523100014269c0fe");
      expect(new URL(r.url).searchParams.has("x-oss-additional-headers")).toBe(false);
    });
    it("signs an STS security token", () => {
      const r = presignOss4Url({
        ...vector,
        date: new Date(1702785388_000),
        securityToken: Redacted.make("token"),
        additionalHeaders: [],
      });
      expect(new URL(r.url).searchParams.get("x-oss-date")).toBe("20231217T035628Z");
      expect(r.signature).toBe("3817ac9d206cd6dfc90f1c09c00be45005602e55898f26f5ddb06d7892e1f8b5");
    });
    it("signs additional headers", () => {
      const r = presignOss4Url({
        ...vector,
        date: new Date(1702783809_000),
        additionalHeaders: ["ZAbc", "abc"],
      });
      expect(new URL(r.url).searchParams.get("x-oss-additional-headers")).toBe("abc;zabc");
      expect(r.signature).toBe("6bd984bfe531afb6db1f7550983a741b103a8c58e5e14f83ea474c2322dfa2b7");
    });
  });

  it("builds every canonical component of a virtual-hosted URL", () => {
    const r = presignOss4Url(request);
    const query =
      "x-oss-additional-headers=host&x-oss-credential=test%2F20260102%2Fcn-hongkong%2Foss%2Faliyun_v4_request&x-oss-date=20260102T030405Z&x-oss-expires=600&x-oss-signature-version=OSS4-HMAC-SHA256";
    expect(r.canonicalRequest).toBe(
      [
        "GET",
        "/test-bucket/a%20b/%21",
        query,
        "host:test-bucket.oss-cn-hongkong.aliyuncs.com\n",
        "host",
        "UNSIGNED-PAYLOAD",
      ].join("\n"),
    );
    expect(r.stringToSign).toBe(
      [
        "OSS4-HMAC-SHA256",
        "20260102T030405Z",
        "20260102/cn-hongkong/oss/aliyun_v4_request",
        sha256(r.canonicalRequest),
      ].join("\n"),
    );
    expect(r.signature).toMatch(/^[a-f0-9]{64}$/);
    expect(r.url).toBe(
      "https://test-bucket.oss-cn-hongkong.aliyuncs.com/a%20b/%21?" +
        query +
        "&x-oss-signature=" +
        r.signature,
    );
    expect(r.headers).toEqual({});
  });
  it("sorts the caller's query between the signature parameters", () => {
    const r = presignOss4Url({
      ...request,
      securityToken: Redacted.make("a+b/c="),
      query: {
        versionId: "v1",
        "response-content-type": "text/csv; charset=utf-8",
        "response-content-disposition": 'attachment; filename="a&b.csv"',
      },
    });
    const query = r.canonicalRequest.split("\n")[2];
    expect(query.split("&").map((p) => p.split("=")[0])).toEqual([
      "response-content-disposition",
      "response-content-type",
      "versionId",
      "x-oss-additional-headers",
      "x-oss-credential",
      "x-oss-date",
      "x-oss-expires",
      "x-oss-security-token",
      "x-oss-signature-version",
    ]);
    expect(query).toContain("response-content-type=text%2Fcsv%3B%20charset%3Dutf-8");
    expect(query).toContain(
      "response-content-disposition=attachment%3B%20filename%3D%22a%26b.csv%22",
    );
    expect(query).toContain("x-oss-security-token=a%2Bb%2Fc%3D");
    const url = new URL(r.url);
    expect(url.searchParams.get("response-content-disposition")).toBe(
      'attachment; filename="a&b.csv"',
    );
    expect(url.searchParams.get("x-oss-security-token")).toBe("a+b/c=");
  });
  it("signs the headers an upload must carry and returns them", () => {
    const r = presignOss4Url({
      ...request,
      method: "PUT",
      headers: { "Content-Type": "text/plain", "x-oss-forbid-overwrite": "true", ignored: "1" },
    });
    expect(r.headers).toEqual({ "content-type": "text/plain", "x-oss-forbid-overwrite": "true" });
    expect(r.canonicalRequest).toContain(
      "\ncontent-type:text/plain\nhost:test-bucket.oss-cn-hongkong.aliyuncs.com\nx-oss-forbid-overwrite:true\n\nhost\n",
    );
    expect(r.canonicalRequest).not.toContain("ignored");
    const other = presignOss4Url({
      ...request,
      method: "PUT",
      headers: { "content-type": "text/html", "x-oss-forbid-overwrite": "true" },
    });
    expect(other.signature).not.toBe(r.signature);
  });
  it("uses the internal host and the loopback override", () => {
    expect(new URL(presignOss4Url({ ...request, internal: true }).url).host).toBe(
      "test-bucket.oss-cn-hongkong-internal.aliyuncs.com",
    );
    const local = presignOss4Url({ ...request, endpointOverride: "http://127.0.0.1:8080/" });
    expect(local.url).toMatch(/^http:\/\/127\.0\.0\.1:8080\/test-bucket\/a%20b\/%21\?/);
    expect(local.canonicalRequest).toContain("\nhost:127.0.0.1:8080\n");
  });
  it("accepts expiresIn from one second to seven days", () => {
    const expires = (expiresIn?: number) =>
      new URL(presignOss4Url({ ...request, expiresIn }).url).searchParams.get("x-oss-expires");
    expect(expires(1)).toBe("1");
    expect(expires(MAX_PRESIGN_SECONDS)).toBe("604800");
    expect(expires(undefined)).toBe("900");
    for (const expiresIn of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 604801])
      expect(() => presignOss4Url({ ...request, expiresIn })).toThrow(AliyunValidationError);
  });
  it("rejects parameters that would break or forge the signature", () => {
    expect(() => presignOss4Url({ ...request, query: { "x-oss-expires": 1 } })).toThrow(
      "x-oss-expires",
    );
    expect(() => presignOss4Url({ ...request, query: { "X-Oss-Signature": "0" } })).toThrow(
      "X-Oss-Signature",
    );
    expect(() => presignOss4Url({ ...request, additionalHeaders: ["range"] })).toThrow("range");
  });
});
