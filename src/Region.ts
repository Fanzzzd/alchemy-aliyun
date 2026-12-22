import { Context, Layer } from "effect";
export type AliyunRegion =
  | "cn-hongkong"
  | "ap-southeast-1"
  | "ap-northeast-1"
  | "cn-shenzhen"
  | "cn-shanghai"
  | "cn-beijing"
  | "cn-hangzhou"
  | "us-west-1"
  | "us-east-1"
  | "eu-central-1"
  | "ap-southeast-3"
  | "ap-southeast-5"
  | "ap-southeast-6"
  | "ap-southeast-7"
  | "ap-northeast-2"
  | "eu-west-1"
  | (string & {});
export const DEFAULT_ALIYUN_REGION = "cn-hongkong";
export class Region extends Context.Service<Region, AliyunRegion>()("Aliyun/Region") {}
export const region = (id: AliyunRegion) => Layer.succeed(Region, id);
/** The host of each service. `pnpm run audit:protocol` checks them against the documented ones. */
export const endpointHost = {
  /** Function Compute 3.0. Every account has its own host in a region. */
  fc: (accountId: string, r: string) => `${accountId}.${r}.fc.aliyuncs.com`,
  /** Object Storage Service. A bucket is a subdomain, and `internal` stays inside the region. */
  oss: (r: string, bucket?: string, internal = false) =>
    `${bucket ? bucket + "." : ""}oss-${r}${internal ? "-internal" : ""}.aliyuncs.com`,
  /** Alibaba Cloud DNS is global: one host serves every region. */
  alidns: () => "alidns.aliyuncs.com",
  /** ApsaraDB RDS. The central host takes the region as a parameter. */
  rds: () => "rds.aliyuncs.com",
  /** Virtual Private Cloud, by region. */
  vpc: (r: string) => `vpc.${r}.aliyuncs.com`,
  /** Elastic Compute Service, by region. It also serves security groups. */
  ecs: (r: string) => `ecs.${r}.aliyuncs.com`,
  /** Security Token Service, by region. */
  sts: (r: string) => `sts.${r}.aliyuncs.com`,
  /** Resource Access Management is global: one host serves every region. */
  ram: () => "ram.aliyuncs.com",
};
