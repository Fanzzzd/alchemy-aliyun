import { it, expect } from "vitest";
import * as Aliyun from "alchemy-aliyun";
import * as FC from "alchemy-aliyun/FC";
import * as DNS from "alchemy-aliyun/DNS";
import * as VPC from "alchemy-aliyun/VPC";
import * as OSS from "alchemy-aliyun/OSS";
import * as RDS from "alchemy-aliyun/RDS";
import * as StateStore from "alchemy-aliyun/StateStore";
import * as Protocol from "alchemy-aliyun/Protocol";
import manifest from "alchemy-aliyun/package.json" with { type: "json" };

it("exposes the same providers and signers through Node package subpaths", () => {
  expect(manifest.name).toBe("alchemy-aliyun");
  expect(FC.Function).toBe(Aliyun.FC.Function);
  expect(DNS.Record).toBe(Aliyun.DNS.Record);
  expect(VPC.Vpc).toBe(Aliyun.VPC.Vpc);
  expect(OSS.Bucket).toBe(Aliyun.OSS.Bucket);
  expect(RDS.ServerlessPostgres).toBe(Aliyun.RDS.ServerlessPostgres);
  expect(StateStore.state).toBe(Aliyun.state);
  expect(Protocol.signAcs3Request).toBe(Aliyun.signAcs3Request);
  expect(Protocol.signOss4Request).toBe(Aliyun.signOss4Request);
});
