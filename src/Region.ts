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
export const endpointHost = {
  fc: (accountId: string, r: string) => `${accountId}.${r}.fc.aliyuncs.com`,
  oss: (r: string, bucket?: string, internal = false) =>
    `${bucket ? bucket + "." : ""}oss-${r}${internal ? "-internal" : ""}.aliyuncs.com`,
  alidns: () => "alidns.aliyuncs.com",
  rds: () => "rds.aliyuncs.com",
  vpc: (r: string) => `vpc.${r}.aliyuncs.com`,
  ecs: (r: string) => `ecs.${r}.aliyuncs.com`,
  sts: (r: string) => `sts.${r}.aliyuncs.com`,
};
