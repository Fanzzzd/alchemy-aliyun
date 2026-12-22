import { Layer } from "effect";
import { AliyunEnvironment } from "./Environment.js";
import type { Credentials } from "./AuthProvider.js";
import { bucketProvider } from "./OSS/Bucket.js";
import { vpcProvider, switchProvider, groupProvider } from "./VPC/index.js";
import { postgresProvider } from "./RDS/ServerlessPostgres.js";
import { functionProvider, triggerProvider, domainProvider } from "./FC/index.js";
import { recordProvider, setProvider, adapterLayer } from "./DNS/index.js";
export const resources = Layer.mergeAll(
  bucketProvider,
  vpcProvider,
  switchProvider,
  groupProvider,
  postgresProvider,
  functionProvider,
  triggerProvider,
  domainProvider,
  recordProvider,
  setProvider,
  adapterLayer,
);
export const providers = (credentials?: Credentials) =>
  resources.pipe(
    Layer.provideMerge(credentials ? AliyunEnvironment.layer(credentials) : AliyunEnvironment.live),
  );
