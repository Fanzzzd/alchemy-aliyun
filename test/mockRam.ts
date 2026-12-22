import { createHash, createHmac, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { evaluateRamPolicy, type RamPolicyDocument } from "../src/RAM/index.ts";

export const ACCOUNT = "123456";
type Form = Record<string, string>;
/** Whoever signs a request: the account itself, a RAM user, or a session of a role. */
export interface Identity {
  kind: "account" | "user" | "session";
  name: string;
  accessKeyId: string;
  secret: string;
  token?: string;
}
interface Key {
  secret: string;
  Status: string;
}
interface Holder {
  id: string;
  attached: Set<string>;
}
export interface MockUser extends Holder {
  DisplayName: string;
  Comments: string;
  keys: Map<string, Key>;
}
export interface MockRole extends Holder {
  Description: string;
  AssumeRolePolicyDocument: string;
  MaxSessionDuration: string;
}
export interface MockPolicy {
  Description: string;
  versions: { VersionId: string; IsDefaultVersion: boolean; PolicyDocument: string }[];
  published: number;
}
interface TrustStatement {
  Effect: string;
  Action: string | string[];
  Principal: Record<string, string | string[]>;
}
class RamError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
const missing = (kind: string) => new RamError(404, "EntityNotExist." + kind);
const conflict = (code: string) => new RamError(409, code);
const list = <T>(value: T | T[]) => (Array.isArray(value) ? value : [value]);

/** An in-memory RAM and STS that enforces the limits and delete order the real ones document. */
export function mockRam(root: Identity, id: () => string) {
  const users = new Map<string, MockUser>();
  const roles = new Map<string, MockRole>();
  const policies = new Map<string, MockPolicy>();
  const system = new Map<string, RamPolicyDocument>();
  const sessions = new Map<string, Identity & { expires: number }>();
  const get = <T>(rows: Map<string, T>, name: string, kind: string): T => {
    const row = rows.get(name);
    if (!row) throw missing(kind);
    return row;
  };
  const checkDocument = (text: string) => {
    if (Buffer.byteLength(text) > 6144) throw new RamError(400, "InvalidParameter.PolicyDocument");
    const document = JSON.parse(text);
    if (document.Version !== "1" || !document.Statement?.length)
      throw new RamError(400, "MalformedPolicyDocument");
    return document;
  };
  const checkTrust = (text: string) => {
    const trust = checkDocument(text) as { Statement: TrustStatement[] };
    for (const { Principal } of trust.Statement)
      for (const arn of list(Principal.RAM ?? [])) {
        const user = /^acs:ram::123456:user\/(.+)$/.exec(arn)?.[1];
        if (user && !users.has(user)) throw new RamError(400, "NoPermission.Principal");
      }
  };
  const checkName = (name: string, pattern: RegExp) => {
    if (!pattern.test(name ?? "")) throw new RamError(400, "InvalidParameter.Name");
  };
  const roleArn = (name: string) => `acs:ram::${ACCOUNT}:role/${name}`;
  const roleOf = (arn: string) => arn.replace(roleArn(""), "");
  const documentOf = (key: string): RamPolicyDocument | undefined => {
    const [type, name] = key.split(":");
    if (type === "System") return system.get(name);
    const current = policies.get(name)?.versions.find((v) => v.IsDefaultVersion);
    return current && JSON.parse(current.PolicyDocument);
  };
  /** Every permission policy attached to a user or role. */
  const documentsOf = (holder: Holder | undefined) =>
    [...(holder?.attached ?? [])].flatMap((key) => documentOf(key) ?? []);
  const startSession = (name: string, seconds = 3600) => {
    const session = {
      kind: "session" as const,
      name,
      accessKeyId: "STS." + randomUUID(),
      secret: randomUUID(),
      token: randomUUID(),
      expires: Date.now() + seconds * 1000,
    };
    sessions.set(session.accessKeyId, session);
    return session;
  };
  const trusts = (name: string, principal: "Service" | "RAM", value: string) =>
    (
      JSON.parse(get(roles, name, "Role").AssumeRolePolicyDocument).Statement as TrustStatement[]
    ).some(
      (s) =>
        s.Effect === "Allow" &&
        list(s.Action).includes("sts:AssumeRole") &&
        list(s.Principal[principal] ?? []).includes(value),
    );

  function identify(accessKeyId: string): Identity | undefined {
    if (accessKeyId === root.accessKeyId) return root;
    const session = sessions.get(accessKeyId);
    if (session) return session.expires > Date.now() ? session : undefined;
    for (const [name, user] of users) {
      const key = user.keys.get(accessKeyId);
      if (key?.Status === "Active") return { kind: "user", name, accessKeyId, secret: key.secret };
    }
  }
  function allows(identity: Identity, action: string, resource: string) {
    if (identity.kind === "account") return true;
    const holder = identity.kind === "user" ? users.get(identity.name) : roles.get(identity.name);
    return evaluateRamPolicy(documentsOf(holder), { action, resource }).allowed;
  }

  function call(action: string, p: Form, caller: Identity): unknown {
    const created = <T>(rows: Map<string, T>, name: string, kind: string, row: T) => {
      if (rows.has(name)) throw conflict("EntityAlreadyExists." + kind);
      rows.set(name, row);
      return {};
    };
    const userView = (name: string) => {
      const { id: UserId, DisplayName, Comments } = get(users, name, "User");
      return { User: { UserId, UserName: name, DisplayName, Comments } };
    };
    const roleView = (name: string) => {
      const { id: RoleId, attached: _, ...row } = get(roles, name, "Role");
      return {
        Role: {
          ...row,
          RoleId,
          RoleName: name,
          Arn: roleArn(name),
          MaxSessionDuration: Number(row.MaxSessionDuration),
        },
      };
    };
    const attachment = /^(Attach|Detach)PolicyTo|^DetachPolicyFrom/.test(action);
    if (attachment) {
      const kind = action.endsWith("Role") ? "Role" : "User";
      const holder = kind === "Role" ? get(roles, p.RoleName, kind) : get(users, p.UserName, kind);
      const key = p.PolicyType + ":" + p.PolicyName;
      if (action.startsWith("Attach")) {
        if (!documentOf(key)) throw missing("Policy");
        if (holder.attached.has(key)) throw conflict(`EntityAlreadyExists.${kind}.Policy`);
        holder.attached.add(key);
      } else if (!holder.attached.delete(key)) throw missing(kind + ".Policy");
      return {};
    }
    switch (action) {
      case "AssumeRole": {
        const name = roleOf(p.RoleArn);
        const role = get(roles, name, "Role");
        if (!p.RoleSessionName || Number(p.DurationSeconds) > Number(role.MaxSessionDuration))
          throw new RamError(400, "InvalidParameter");
        const principal = `acs:ram::${ACCOUNT}:${caller.kind === "user" ? "user/" + caller.name : "root"}`;
        if (!trusts(name, "RAM", principal)) throw new RamError(403, "NoPermission");
        const session = startSession(name, Number(p.DurationSeconds));
        return {
          Credentials: {
            AccessKeyId: session.accessKeyId,
            AccessKeySecret: session.secret,
            SecurityToken: session.token,
            Expiration: new Date(session.expires).toISOString(),
          },
        };
      }
      case "CreateRole":
        checkName(p.RoleName, /^[A-Za-z0-9.-]{1,64}$/);
        checkTrust(p.AssumeRolePolicyDocument);
        return created(roles, p.RoleName, "Role", {
          id: id(),
          attached: new Set<string>(),
          Description: p.Description ?? "",
          AssumeRolePolicyDocument: p.AssumeRolePolicyDocument,
          MaxSessionDuration: p.MaxSessionDuration ?? "3600",
        });
      case "GetRole":
        return roleView(p.RoleName);
      case "UpdateRole": {
        const role = get(roles, p.RoleName, "Role");
        checkTrust(p.NewAssumeRolePolicyDocument);
        role.AssumeRolePolicyDocument = p.NewAssumeRolePolicyDocument;
        role.Description = p.NewDescription;
        role.MaxSessionDuration = p.NewMaxSessionDuration;
        return roleView(p.RoleName);
      }
      case "DeleteRole":
        if (get(roles, p.RoleName, "Role").attached.size)
          throw conflict("DeleteConflict.Role.Policy");
        roles.delete(p.RoleName);
        return {};
      case "CreatePolicy":
        checkName(p.PolicyName, /^[A-Za-z0-9-]{1,128}$/);
        checkDocument(p.PolicyDocument);
        return created(policies, p.PolicyName, "Policy", {
          Description: p.Description ?? "",
          published: 1,
          versions: [{ VersionId: "v1", IsDefaultVersion: true, PolicyDocument: p.PolicyDocument }],
        });
      case "GetPolicy": {
        const { Description, versions } = get(policies, p.PolicyName, "Policy");
        const current = versions.find((v) => v.IsDefaultVersion);
        return {
          Policy: {
            PolicyName: p.PolicyName,
            PolicyType: "Custom",
            Description,
            DefaultVersion: current?.VersionId,
          },
          DefaultPolicyVersion: current,
        };
      }
      case "UpdatePolicyDescription":
        get(policies, p.PolicyName, "Policy").Description = p.NewDescription;
        return {};
      case "ListPolicyVersions":
        // The real API promises no order.
        return {
          PolicyVersions: {
            PolicyVersion: get(policies, p.PolicyName, "Policy").versions.toReversed(),
          },
        };
      case "CreatePolicyVersion": {
        const policy = get(policies, p.PolicyName, "Policy");
        checkDocument(p.PolicyDocument);
        if (policy.versions.length >= 5) throw conflict("LimitExceeded.Policy.Version");
        const IsDefaultVersion = p.SetAsDefault === "true";
        if (IsDefaultVersion) for (const v of policy.versions) v.IsDefaultVersion = false;
        policy.versions.push({
          VersionId: "v" + ++policy.published,
          IsDefaultVersion,
          PolicyDocument: p.PolicyDocument,
        });
        return {};
      }
      case "DeletePolicyVersion": {
        const policy = get(policies, p.PolicyName, "Policy");
        const version = policy.versions.find((v) => v.VersionId === p.VersionId);
        if (!version) throw missing("Policy.Version");
        if (version.IsDefaultVersion) throw conflict("DeleteConflict.PolicyVersion.Default");
        policy.versions = policy.versions.filter((v) => v !== version);
        return {};
      }
      case "DeletePolicy": {
        const key = "Custom:" + p.PolicyName;
        if ([...users.values(), ...roles.values()].some((h) => h.attached.has(key)))
          throw conflict("DeleteConflict.Policy.Attachment");
        if (get(policies, p.PolicyName, "Policy").versions.length > 1)
          throw conflict("DeleteConflict.Policy.Version");
        policies.delete(p.PolicyName);
        return {};
      }
      case "ListPoliciesForRole":
      case "ListPoliciesForUser": {
        const holder = p.RoleName ? get(roles, p.RoleName, "Role") : get(users, p.UserName, "User");
        return {
          Policies: {
            Policy: [...holder.attached].map((key) => {
              const [PolicyType, PolicyName] = key.split(":");
              return { PolicyType, PolicyName };
            }),
          },
        };
      }
      case "CreateUser":
        checkName(p.UserName, /^[A-Za-z0-9._-]{1,64}$/);
        created(users, p.UserName, "User", {
          id: id(),
          attached: new Set<string>(),
          DisplayName: p.DisplayName,
          Comments: p.Comments ?? "",
          keys: new Map<string, Key>(),
        });
        return userView(p.UserName);
      case "GetUser":
        return userView(p.UserName);
      case "UpdateUser": {
        const user = get(users, p.UserName, "User");
        user.DisplayName = p.NewDisplayName;
        user.Comments = p.NewComments;
        return userView(p.UserName);
      }
      case "DeleteUser": {
        const user = get(users, p.UserName, "User");
        if (user.keys.size) throw conflict("DeleteConflict.User.AccessKey");
        if (user.attached.size) throw conflict("DeleteConflict.User.Policy");
        users.delete(p.UserName);
        return {};
      }
      case "CreateAccessKey": {
        const { keys } = get(users, p.UserName, "User");
        if (keys.size >= 2) throw conflict("LimitExceeded.User.AccessKey");
        const key = { secret: randomUUID(), Status: "Active" };
        const AccessKeyId = "LTAI" + id();
        keys.set(AccessKeyId, key);
        return { AccessKey: { AccessKeyId, AccessKeySecret: key.secret, Status: key.Status } };
      }
      case "ListAccessKeys":
        return {
          AccessKeys: {
            AccessKey: [...get(users, p.UserName, "User").keys].map(([AccessKeyId, k]) => ({
              AccessKeyId,
              Status: k.Status,
            })),
          },
        };
      case "UpdateAccessKey":
        get(get(users, p.UserName, "User").keys, p.UserAccessKeyId, "User.AccessKey").Status =
          p.Status;
        return {};
      case "DeleteAccessKey":
        if (!get(users, p.UserName, "User").keys.delete(p.UserAccessKeyId))
          throw missing("User.AccessKey");
        return {};
    }
    throw new RamError(400, "UnexpectedAction");
  }
  return {
    users,
    roles,
    policies,
    system,
    identify,
    allows,
    trusts,
    roleArn,
    roleOf,
    startSession,
    documentsOf,
    /** Answer a call with a status and a JSON body. */
    respond(action: string, p: Form, caller: Identity): { status: number; body: unknown } {
      try {
        return { status: 200, body: call(action, p, caller) };
      } catch (e) {
        if (!(e instanceof RamError)) throw e;
        return { status: e.status, body: { Code: e.code, RequestId: "mock", Message: "refused" } };
      }
    },
  };
}
export type MockRam = ReturnType<typeof mockRam>;

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const mac = (key: string | Buffer, value: string) =>
  createHmac("sha256", key).update(value).digest();
/**
 * Check an OSS V4 signature from the raw request, in its header or its URL.
 * This is a second implementation on purpose: it shares no code with the signer.
 */
export function verifyOss4(
  req: IncomingMessage,
  identify: (accessKeyId: string) => Identity | undefined,
): { identity: Identity } | { error: string } {
  const [path, search = ""] = (req.url ?? "").split("?");
  const pairs = search.split("&").filter(Boolean);
  const parameters = new Map(
    pairs.map((pair) => {
      const [name, value = ""] = pair.split("=");
      return [name, decodeURIComponent(value)];
    }),
  );
  const presigned = parameters.has("x-oss-signature");
  const auth = req.headers.authorization ?? "";
  const field = (name: string) => new RegExp(`${name}=([^,]+)`).exec(auth)?.[1] ?? "";
  if (presigned ? auth : !auth.startsWith("OSS4-HMAC-SHA256 ")) return { error: "Unsigned" };
  if (presigned && parameters.get("x-oss-signature-version") !== "OSS4-HMAC-SHA256")
    return { error: "InvalidSignatureVersion" };
  const credential = presigned ? (parameters.get("x-oss-credential") ?? "") : field("Credential");
  const [accessKeyId, day, region, product, terminator] = credential.split("/");
  if (region !== "cn-hongkong" || product !== "oss" || terminator !== "aliyun_v4_request")
    return { error: "InvalidCredentialScope" };
  const identity = identify(accessKeyId);
  if (!identity) return { error: "InvalidAccessKeyId" };
  const token = presigned
    ? parameters.get("x-oss-security-token")
    : req.headers["x-oss-security-token"];
  if (token !== identity.token) return { error: "InvalidSecurityToken" };

  const date = (presigned ? parameters.get("x-oss-date") : String(req.headers["x-oss-date"])) ?? "";
  const at = Date.parse(
    date.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"),
  );
  const expires = Number(parameters.get("x-oss-expires"));
  if (presigned && !(expires >= 1 && expires <= 604800)) return { error: "InvalidExpires" };
  const age = Date.now() - at;
  if (!date.startsWith(day) || (presigned ? age > expires * 1000 : Math.abs(age) > 900_000))
    return { error: presigned ? "RequestExpired" : "RequestTimeTooSkewed" };

  const additional = (
    presigned ? (parameters.get("x-oss-additional-headers") ?? "") : field("AdditionalHeaders")
  )
    .split(";")
    .filter(Boolean);
  const signed = Object.keys(req.headers)
    .filter(
      (name) =>
        name.startsWith("x-oss-") ||
        ["content-type", "content-md5"].includes(name) ||
        additional.includes(name),
    )
    .toSorted();
  const query = pairs
    .filter((pair) => !pair.startsWith("x-oss-signature="))
    .map((pair) => (pair.endsWith("=") ? pair.slice(0, -1) : pair))
    .toSorted((a, b) => (a.split("=")[0] < b.split("=")[0] ? -1 : 1))
    .join("&");
  const payload = presigned ? "UNSIGNED-PAYLOAD" : String(req.headers["x-oss-content-sha256"]);
  const canonical = `${req.method}\n${path}\n${query}\n${signed.map((n) => `${n}:${String(req.headers[n]).trim()}\n`).join("")}\n${additional.join(";")}\n${payload}`;
  const text = `OSS4-HMAC-SHA256\n${date}\n${day}/${region}/oss/aliyun_v4_request\n${hash(canonical)}`;
  let key: string | Buffer = "aliyun_v4" + identity.secret;
  for (const part of [day, region, "oss", "aliyun_v4_request"]) key = mac(key, part);
  const signature = presigned ? parameters.get("x-oss-signature") : field("Signature");
  return mac(key, text).toString("hex") === signature
    ? { identity }
    : { error: "SignatureDoesNotMatch" };
}
