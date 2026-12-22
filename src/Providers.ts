import { Layer } from "effect";
import { AliyunEnvironment } from "./Environment.js";
import type { Credentials } from "./AuthProvider.js";
import {
  bindings as ossBindings,
  bucketObjectProvider,
  bucketPolicyProvider,
  bucketProvider,
} from "./OSS/index.js";
import { vpcProvider, switchProvider, groupProvider } from "./VPC/index.js";
import { postgresProvider } from "./RDS/index.js";
import {
  aliasProvider,
  asyncInvokeConfigProvider,
  bindings as fcBindings,
  concurrencyConfigProvider,
  domainProvider,
  functionProvider,
  triggerProvider,
} from "./FC/index.js";
import { recordProvider, setProvider, adapterLayer } from "./DNS/index.js";
import {
  accessKeyProvider,
  groupMembershipProvider,
  groupPolicyAttachmentProvider,
  groupProvider as userGroupProvider,
  policyProvider,
  rolePolicyAttachmentProvider,
  roleProvider,
  userPolicyAttachmentProvider,
  userProvider,
} from "./RAM/index.js";
/** The provider of every resource, and the implementation of every binding. */
export const resources = Layer.mergeAll(
  bucketProvider,
  bucketObjectProvider,
  bucketPolicyProvider,
  vpcProvider,
  switchProvider,
  groupProvider,
  postgresProvider,
  functionProvider,
  triggerProvider,
  domainProvider,
  aliasProvider,
  asyncInvokeConfigProvider,
  concurrencyConfigProvider,
  recordProvider,
  setProvider,
  adapterLayer,
  roleProvider,
  policyProvider,
  rolePolicyAttachmentProvider,
  userProvider,
  accessKeyProvider,
  userPolicyAttachmentProvider,
  userGroupProvider,
  groupPolicyAttachmentProvider,
  groupMembershipProvider,
  ossBindings,
  fcBindings,
);
export const providers = (credentials?: Credentials) =>
  resources.pipe(
    Layer.provideMerge(credentials ? AliyunEnvironment.layer(credentials) : AliyunEnvironment.live),
  );
