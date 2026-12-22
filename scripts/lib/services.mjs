// Working copies of KMS, Message Service, Log Service, Certificate Management Service and
// Container Registry, as far as this package uses them. network.mjs has those of Virtual
// Private Cloud, security groups, KVStore and Alibaba Cloud DNS. The protocol audit and the tests run the
// package against them. They follow the documentation in official.mjs, keep what they are
// given, and share no code with src/.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { emulateNetwork } from "./network.mjs";
import { mnsOperation, projectOf, rpcNeeds, slsOperation } from "./official.mjs";
import { readLogGroup, unpackLz4 } from "./wire.mjs";

/** An error answer of a service. */
class Refusal extends Error {
  /** @param {number} status @param {string} code */
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
/** @returns {never} */
const refuse = (status, code) => {
  throw new Refusal(status, code);
};
const DAY = 86_400_000;
const isoOf = (time) => new Date(time).toISOString().replace(/\.\d+Z$/, "Z");
const md5 = (text) => createHash("md5").update(text).digest("hex").toUpperCase();
const TEXT = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&amp;": "&" };
const escape = (text) =>
  String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\r", "&#13;");
/** Read text the way an XML parser does: a bare carriage return becomes a line feed. */
const unescape = (text) =>
  text
    .replaceAll(/\r\n?/g, "\n")
    .replaceAll(/&(?:lt|gt|quot|apos|amp);|&#(\d+);/g, (entity, code) =>
      code ? String.fromCodePoint(Number(code)) : TEXT[entity],
    );
const NAMESPACE = 'xmlns="http://mns.aliyuncs.com/doc/v1/"';
/** The elements in a piece of XML that have only text in them. */
const fieldsOf = (xml) =>
  Object.fromEntries(
    [...xml.matchAll(/<(\w+)>([^<]*)<\/\1>/g)].map(([, name, text]) => [name, unescape(text)]),
  );
const xmlOf = (values) =>
  Object.entries(values)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `<${name}>${escape(value)}</${name}>`)
    .join("");

/**
 * One account in one region.
 * @param {{ region: string, account: string }} place
 */
export function emulateServices({ region, account }) {
  /** Change what the services do, to see how the package takes it. */
  const settings = {
    /** Most items KMS and CAS put on a page, whatever a request asks for. */
    pageSize: 100,
    /** How often a new project, logstore, queue or domain still answers as if it were not there. */
    hiddenReads: 0,
    /** How often something in a network, or an instance of KVStore, still shows its last change. */
    pendingReads: 0,
    /** The codes of messages of a batch that Message Service does not take, by their index. */
    refusedMessages: /** @type {Record<number, string>} */ ({}),
    /** Whether Log Service gives up on a search before it is through. */
    incompleteSearch: false,
  };
  const keys = new Map(),
    aliases = new Map(),
    secrets = new Map(),
    queues = new Map(),
    topics = new Map(),
    subscriptions = new Map(),
    projects = new Map(),
    certificates = new Map(),
    namespaces = new Map(),
    repositories = new Map();
  /** What was made with a `ClientToken`. */
  const tokens = new Map();
  const counts = new Map();
  /** The next number of its kind. @param {string} kind */
  const next = (kind) => {
    const number = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, number);
    return number;
  };
  const arn = (service, resource) => `acs:${service}:${region}:${account}:${resource}`;
  const find = (map, name, code, status = 404) => {
    const row = map.get(name) ?? refuse(status, code);
    if (row.hidden > 0) {
      row.hidden--;
      refuse(status, code);
    }
    return row;
  };
  const page = (rows, { number, size }) => {
    const limit = Math.min(Number(size), settings.pageSize);
    return rows.slice((Number(number) - 1) * limit, Number(number) * limit);
  };

  const network = emulateNetwork({ settings, next, page, refuse });

  // Key Management Service -------------------------------------------------------------------
  const keyOf = (name) => {
    const id = name.startsWith("alias/") ? aliases.get(name)?.KeyId : name;
    return keys.get(id) ?? refuse(404, "Forbidden.KeyNotFound");
  };
  const usable = (key) => (key.KeyState === "Enabled" ? key : refuse(409, "Rejected.Disabled"));
  const secretOf = (name) => secrets.get(name) ?? refuse(404, "Forbidden.ResourceNotFound");
  const liveSecret = (name) => {
    const secret = secretOf(name);
    return secret.PlannedDeleteTime ? refuse(409, "Rejected.ResourceInDeleteWindow") : secret;
  };
  /** The key only opens a blob with the context it was closed with. */
  const seal = (key, context, data) =>
    Buffer.from(JSON.stringify([key.KeyId, context ?? "{}", data])).toString("base64");
  const sealedWith = (blob) => {
    try {
      return JSON.parse(Buffer.from(blob, "base64").toString());
    } catch {
      return refuse(400, "InvalidCiphertext");
    }
  };
  const addVersion = (secret, { VersionId, SecretData, SecretDataType = "text" }) => {
    if (secret.versions.has(VersionId)) refuse(409, "Rejected.ResourceExist");
    if (SecretDataType === "binary" && !/^[A-Za-z0-9+/]+=*$/.test(SecretData))
      refuse(400, "InvalidParameter");
    secret.previous = secret.current;
    secret.current = VersionId;
    secret.versions.set(VersionId, { SecretData, SecretDataType });
  };
  /** A row without what the service keeps to itself, or does not have. */
  const without = (row, ...names) =>
    Object.fromEntries(
      Object.entries(row).filter(([name, value]) => !names.includes(name) && value !== undefined),
    );
  const metadata = (key) => ({ KeyMetadata: without(key, "Tags") });
  /** @param {string} KeyId @param {Record<string, string>} [form] */
  const addKey = (KeyId, form = {}) => {
    const { Description = "", KeySpec = "Aliyun_AES_256", KeyUsage, Origin, ...rest } = form;
    const signs = /^(?:RSA|EC)/.test(KeySpec);
    const key = {
      KeyId,
      Arn: arn("kms", "key/" + KeyId),
      Description,
      KeySpec,
      KeyUsage: KeyUsage ?? (signs ? "SIGN/VERIFY" : "ENCRYPT/DECRYPT"),
      Origin: Origin ?? "Aliyun_KMS",
      ProtectionLevel: "SOFTWARE",
      KeyState: Origin === "EXTERNAL" ? "PendingImport" : "Enabled",
      ...(rest.DKMSInstanceId ? { DKMSInstanceId: rest.DKMSInstanceId } : {}),
      Tags: JSON.parse(rest.Tags ?? "[]"),
    };
    keys.set(KeyId, key);
    return key;
  };
  const kms = {
    CreateKey: (form) => metadata(addKey("key-" + randomUUID(), form)),
    DescribeKey: ({ KeyId }) => metadata(keyOf(KeyId)),
    ListKeys({ Filters = "[]", PageNumber, PageSize }) {
      const wanted = (kind) => JSON.parse(Filters).find((f) => f.Key === kind)?.Values;
      const [names, values] = [wanted("TagKey"), wanted("TagValue")];
      const rows = [...keys.values()].filter(
        ({ Tags }) =>
          !names ||
          Tags.some(
            (t) => names.includes(t.TagKey) && (values ?? [t.TagValue]).includes(t.TagValue),
          ),
      );
      return {
        TotalCount: rows.length,
        Keys: {
          Key: page(rows, { number: PageNumber, size: PageSize }).map(({ KeyId }) => ({ KeyId })),
        },
      };
    },
    UpdateKeyDescription({ KeyId, Description }) {
      keyOf(KeyId).Description = Description;
    },
    EnableKey({ KeyId }) {
      const key = keyOf(KeyId);
      if (!/^(?:Enabled|Disabled)$/.test(key.KeyState)) refuse(409, "Rejected.InvalidState");
      key.KeyState = "Enabled";
    },
    DisableKey({ KeyId }) {
      const key = keyOf(KeyId);
      if (!/^(?:Enabled|Disabled)$/.test(key.KeyState)) refuse(409, "Rejected.InvalidState");
      key.KeyState = "Disabled";
    },
    ScheduleKeyDeletion({ KeyId, PendingWindowInDays }) {
      const key = keyOf(KeyId);
      const days = Number(PendingWindowInDays);
      if (!(days >= 7 && days <= 366)) refuse(400, "InvalidParameter");
      if (key.KeyState === "PendingDeletion") refuse(409, "Rejected.PendingDeletion");
      Object.assign(key, {
        KeyState: "PendingDeletion",
        DeleteDate: isoOf(Date.now() + days * DAY),
      });
    },
    CancelKeyDeletion({ KeyId }) {
      const key = keyOf(KeyId);
      if (key.KeyState !== "PendingDeletion") refuse(409, "Rejected.InvalidState");
      Object.assign(key, { KeyState: "Enabled", DeleteDate: undefined });
    },
    CreateAlias({ AliasName, KeyId }) {
      if (aliases.has(AliasName)) refuse(409, "Rejected.AliasExists");
      aliases.set(AliasName, { AliasName, KeyId: keyOf(KeyId).KeyId });
    },
    UpdateAlias({ AliasName, KeyId }) {
      find(aliases, AliasName, "Forbidden.AliasNotFound").KeyId = keyOf(KeyId).KeyId;
    },
    DeleteAlias({ AliasName }) {
      find(aliases, AliasName, "Forbidden.AliasNotFound");
      aliases.delete(AliasName);
    },
    ListAliases({ PageNumber, PageSize }) {
      const rows = [...aliases.values()];
      return {
        TotalCount: rows.length,
        Aliases: { Alias: page(rows, { number: PageNumber, size: PageSize }) },
      };
    },
    CreateSecret({ SecretName, Description = "", EncryptionKeyId, DKMSInstanceId, ...version }) {
      const old = secrets.get(SecretName);
      if (old)
        refuse(
          409,
          old.PlannedDeleteTime ? "Rejected.ResourceInDeleteWindow" : "Rejected.ResourceExist",
        );
      const secret = {
        SecretName,
        Arn: arn("kms", "secret/" + SecretName),
        Description,
        ...(EncryptionKeyId ? { EncryptionKeyId: usable(keyOf(EncryptionKeyId)).KeyId } : {}),
        ...(DKMSInstanceId ? { DKMSInstanceId } : {}),
        versions: new Map(),
      };
      addVersion(secret, version);
      secrets.set(SecretName, secret);
      return { SecretName, Arn: secret.Arn, VersionId: secret.current };
    },
    DescribeSecret: ({ SecretName }) =>
      without(secretOf(SecretName), "versions", "current", "previous"),
    ListSecrets({ PageNumber, PageSize }) {
      const rows = [...secrets.values()].map(({ SecretName, PlannedDeleteTime }) => ({
        SecretName,
        ...(PlannedDeleteTime ? { PlannedDeleteTime } : {}),
      }));
      return {
        TotalCount: rows.length,
        SecretList: { Secret: page(rows, { number: PageNumber, size: PageSize }) },
      };
    },
    UpdateSecret({ SecretName, Description }) {
      liveSecret(SecretName).Description = Description;
      return { SecretName };
    },
    GetSecretValue({ SecretName, VersionId, VersionStage = "ACSCurrent" }) {
      const secret = liveSecret(SecretName);
      const id =
        VersionId ?? { ACSCurrent: secret.current, ACSPrevious: secret.previous }[VersionStage];
      const version = secret.versions.get(id) ?? refuse(404, "Forbidden.ResourceNotFound");
      return {
        SecretName,
        VersionId: id,
        ...version,
        VersionStages: {
          VersionStage: [
            ...(id === secret.current ? ["ACSCurrent"] : []),
            ...(id === secret.previous ? ["ACSPrevious"] : []),
          ],
        },
      };
    },
    PutSecretValue({ SecretName, ...version }) {
      addVersion(liveSecret(SecretName), version);
      return { SecretName, VersionId: version.VersionId };
    },
    RestoreSecret({ SecretName }) {
      const secret = secretOf(SecretName);
      if (!secret.PlannedDeleteTime) refuse(409, "Rejected.ResourceNotInDeleteWindow");
      delete secret.PlannedDeleteTime;
      return { SecretName };
    },
    DeleteSecret({ SecretName, ForceDeleteWithoutRecovery, RecoveryWindowInDays }) {
      const secret = liveSecret(SecretName);
      if (ForceDeleteWithoutRecovery === "true") {
        if (RecoveryWindowInDays) refuse(400, "InvalidParameter");
        secrets.delete(SecretName);
        return { SecretName };
      }
      const days = Number(RecoveryWindowInDays ?? 30);
      if (!(days >= 7 && days <= 30)) refuse(400, "InvalidParameter");
      secret.PlannedDeleteTime = isoOf(Date.now() + days * DAY);
      return { SecretName, PlannedDeleteTime: secret.PlannedDeleteTime };
    },
    Encrypt({ KeyId, Plaintext, EncryptionContext }) {
      const key = usable(keyOf(KeyId));
      return {
        KeyId: key.KeyId,
        KeyVersionId: "version-1",
        CiphertextBlob: seal(key, EncryptionContext, Plaintext),
      };
    },
    Decrypt({ CiphertextBlob, EncryptionContext = "{}" }) {
      const [id, context, Plaintext] = sealedWith(CiphertextBlob);
      const key = usable(keyOf(id));
      if (context !== EncryptionContext) refuse(400, "InvalidParameter");
      return { KeyId: key.KeyId, KeyVersionId: "version-1", Plaintext };
    },
    GenerateDataKey({ KeyId, KeySpec = "AES_256", NumberOfBytes, EncryptionContext }) {
      const key = usable(keyOf(KeyId));
      const size = Number(NumberOfBytes ?? { AES_256: 32, AES_128: 16 }[KeySpec]);
      const Plaintext = randomBytes(size).toString("base64");
      return {
        KeyId: key.KeyId,
        KeyVersionId: "version-1",
        Plaintext,
        CiphertextBlob: seal(key, EncryptionContext, Plaintext),
      };
    },
  };

  // Certificate Management Service ----------------------------------------------------------
  const certificateOf = (id) => certificates.get(Number(id)) ?? refuse(404, "NotFound");
  const cas = {
    UploadUserCertificate({ Name, Cert, Key, ClientToken }) {
      const known = tokens.get(ClientToken);
      if (known) return known;
      if ([...certificates.values()].some((row) => row.Name === Name)) refuse(400, "NameRepeat");
      if (!Cert.startsWith("-----BEGIN CERTIFICATE-----") || !Key.includes("PRIVATE KEY-----"))
        refuse(400, "InvalidParameter");
      const Id = next("certificate");
      // CAS keeps the text with one line feed at its end.
      const tidy = (pem) => pem.replaceAll("\r\n", "\n").trimEnd() + "\n";
      certificates.set(Id, {
        Id,
        Name,
        Cert: tidy(Cert),
        Key: tidy(Key),
        Common: "example.com",
        Sans: "example.com,*.example.com",
        EndDate: "2027-12-22",
      });
      const answer = { CertId: Id };
      if (ClientToken) tokens.set(ClientToken, answer);
      return answer;
    },
    GetUserCertificateDetail: ({ CertId }) => ({ ...certificateOf(CertId) }),
    DeleteUserCertificate({ CertId }) {
      certificateOf(CertId);
      certificates.delete(Number(CertId));
    },
    ListUserCertificateOrder({ OrderType, CurrentPage, ShowSize }) {
      if (OrderType !== "UPLOAD") refuse(400, "InvalidParameter");
      const rows = [...certificates.values()].map(({ Id, Name }) => ({ CertificateId: Id, Name }));
      return {
        TotalCount: rows.length,
        CertificateOrderList: page(rows, { number: CurrentPage, size: ShowSize }),
      };
    },
  };

  // Container Registry ----------------------------------------------------------------------
  // It answers refusals with status 200.
  const instanceOf = (id) => (/^cri-\w+$/.test(id) ? id : refuse(200, "INSTANCE_NOT_EXIST"));
  const namespaceOf = ({ InstanceId, NamespaceName }) =>
    namespaces.get(`${instanceOf(InstanceId)}/${NamespaceName}`) ??
    refuse(200, "NAMESPACE_NOT_EXIST");
  const repositoryOf = ({ InstanceId, RepoId, RepoNamespaceName, RepoName }) =>
    [...repositories.values()].find(
      (row) =>
        row.InstanceId === instanceOf(InstanceId) &&
        (RepoId
          ? row.RepoId === RepoId
          : row.RepoNamespaceName === RepoNamespaceName && row.RepoName === RepoName),
    ) ?? refuse(200, "REPO_NOT_EXIST");
  const isTrue = (text) => text === "true";
  const cr = {
    CreateNamespace({ InstanceId, NamespaceName, AutoCreateRepo, DefaultRepoType }) {
      const at = `${instanceOf(InstanceId)}/${NamespaceName}`;
      if (namespaces.has(at)) refuse(200, "NAMESPACE_ALREADY_EXIST");
      namespaces.set(at, {
        InstanceId,
        NamespaceName,
        NamespaceId: "crn-" + next("namespace"),
        AutoCreateRepo: isTrue(AutoCreateRepo),
        DefaultRepoType,
      });
    },
    GetNamespace: (form) => ({ ...namespaceOf(form) }),
    UpdateNamespace(form) {
      Object.assign(namespaceOf(form), {
        AutoCreateRepo: isTrue(form.AutoCreateRepo),
        DefaultRepoType: form.DefaultRepoType,
      });
    },
    DeleteNamespace(form) {
      const { InstanceId, NamespaceName } = namespaceOf(form);
      const inside = (row) =>
        row.InstanceId === InstanceId && row.RepoNamespaceName === NamespaceName;
      if ([...repositories.values()].some(inside)) refuse(200, "NAMESPACE_NOT_EMPTY");
      namespaces.delete(`${InstanceId}/${NamespaceName}`);
    },
    CreateRepository({ InstanceId, RepoNamespaceName, RepoName, ...settings }) {
      namespaceOf({ InstanceId, NamespaceName: RepoNamespaceName });
      const at = `${InstanceId}/${RepoNamespaceName}/${RepoName}`;
      if (repositories.has(at)) refuse(200, "REPO_ALREADY_EXIST");
      const RepoId = "crr-" + next("repository");
      const TagImmutability = isTrue(settings.TagImmutability);
      repositories.set(at, {
        InstanceId,
        RepoNamespaceName,
        RepoName,
        RepoId,
        ...settings,
        TagImmutability,
      });
      return { RepoId };
    },
    GetRepository: (form) => ({ ...repositoryOf(form) }),
    UpdateRepository(form) {
      const { RepoType, Summary, Detail, TagImmutability } = form;
      Object.assign(repositoryOf(form), {
        RepoType,
        Summary,
        Detail,
        TagImmutability: isTrue(TagImmutability),
      });
    },
    DeleteRepository(form) {
      const { InstanceId, RepoNamespaceName, RepoName } = repositoryOf(form);
      repositories.delete(`${InstanceId}/${RepoNamespaceName}/${RepoName}`);
    },
    GetAuthorizationToken({ InstanceId, ExpiresInHours }) {
      instanceOf(InstanceId);
      const hours = Number(ExpiresInHours);
      if (!(hours >= 1 && hours <= 24)) refuse(400, "InvalidParameter");
      return {
        TempUsername: "cr_temp_user",
        AuthorizationToken: "token-" + randomUUID(),
        ExpireTime: Date.now() + hours * 3_600_000,
      };
    },
  };

  // Message Service -------------------------------------------------------------------------
  const QUEUE = {
    DelaySeconds: "0",
    MaximumMessageSize: "65536",
    MessageRetentionPeriod: "345600",
    VisibilityTimeout: "30",
    PollingWaitSeconds: "0",
    LoggingEnabled: "False",
  };
  const TOPIC = { MaximumMessageSize: "65536", LoggingEnabled: "False" };
  const queueOf = (name) => find(queues, name, "QueueNotExist");
  const topicOf = (name) => find(topics, name, "TopicNotExist");
  const subscriptionOf = ([topic, name]) => {
    topicOf(topic);
    return find(subscriptions, `${topic}/${name}`, "SubscriptionNotExist");
  };
  const document = (rootName, content) =>
    `<?xml version="1.0"?><${rootName} ${NAMESPACE}>${content}</${rootName}>`;
  /** Creating what is there with the same settings changes nothing. With others it fails. */
  const create = (map, name, row, code) => {
    const old = map.get(name);
    if (old && JSON.stringify(old.settings) !== JSON.stringify(row.settings)) refuse(409, code);
    if (old) return { status: 204 };
    map.set(name, row);
    return { status: 201 };
  };
  const enqueue = (queue, body, delay = queue.settings.DelaySeconds) => {
    if (Buffer.byteLength(body) > Number(queue.settings.MaximumMessageSize))
      refuse(400, "MessageBodyTooLarge");
    const now = Date.now();
    const message = {
      MessageId: `${md5(String(next("message")))}-1`,
      MessageBody: body,
      EnqueueTime: now,
      NextVisibleTime: now + Number(delay) * 1000,
      DequeueCount: 0,
    };
    queue.messages.push(message);
    return { MessageId: message.MessageId, MessageBodyMD5: md5(body) };
  };
  const receive = (queue, count) => {
    const now = Date.now();
    const visible = queue.messages.filter((m) => m.NextVisibleTime <= now).slice(0, count);
    if (!visible.length) refuse(404, "MessageNotExist");
    return visible.map((message) => {
      message.NextVisibleTime = now + Number(queue.settings.VisibilityTimeout) * 1000;
      message.FirstDequeueTime ??= now;
      message.DequeueCount++;
      // It names the time and the message, and ends as base64 does.
      message.ReceiptHandle = `${next("receipt")}-ZWNo+/${message.DequeueCount}==`;
      const { MessageBody, ...rest } = message;
      return xmlOf({ MessageBody, MessageBodyMD5: md5(MessageBody), ...rest });
    });
  };
  const deliver = (topic, message, tag) => {
    for (const { settings: to, topicName } of subscriptions.values()) {
      if (topicName !== topic || (to.FilterTag && to.FilterTag !== tag)) continue;
      const queue = queues.get(/^acs:mns:[^:]+:\d+:queues\/(.+)$/.exec(to.Endpoint)?.[1]);
      if (!queue) continue;
      const wrapped = document(
        "Notification",
        xmlOf({ TopicOwner: account, TopicName: topic, Message: message, MessageTag: tag }),
      );
      enqueue(queue, to.NotifyContentFormat === "SIMPLIFIED" ? message : wrapped);
    }
  };
  /** Settings the way Message Service gives them back, and never in the case it got them. */
  const settingsOf = (defaults, xml) => {
    const sent = fieldsOf(xml);
    for (const name of Object.keys(sent)) if (!(name in defaults)) refuse(400, "MalformedXML");
    return { ...defaults, ...sent };
  };
  const mns = {
    CreateQueue([name], xml) {
      const row = { settings: settingsOf(QUEUE, xml), messages: [], hidden: settings.hiddenReads };
      return create(queues, name, row, "QueueAlreadyExist");
    },
    SetQueueAttributes([name], xml) {
      const queue = queueOf(name);
      queue.settings = settingsOf(queue.settings, xml);
      return { status: 204 };
    },
    GetQueueAttributes([name]) {
      const queue = queueOf(name);
      const active = queue.messages.filter((m) => m.NextVisibleTime <= Date.now()).length;
      const row = { QueueName: name, ...queue.settings, ActiveMessages: active };
      return { body: document("Queue", xmlOf(row)) };
    },
    DeleteQueue([name]) {
      queueOf(name);
      queues.delete(name);
      return { status: 204 };
    },
    CreateTopic: ([name], xml) =>
      create(topics, name, { settings: settingsOf(TOPIC, xml) }, "TopicAlreadyExist"),
    SetTopicAttributes([name], xml) {
      const topic = topicOf(name);
      topic.settings = settingsOf(topic.settings, xml);
      return { status: 204 };
    },
    GetTopicAttributes: ([name]) => ({
      body: document("Topic", xmlOf({ TopicName: name, ...topicOf(name).settings })),
    }),
    DeleteTopic([name]) {
      topicOf(name);
      topics.delete(name);
      for (const at of subscriptions.keys())
        if (at.startsWith(name + "/")) subscriptions.delete(at);
      return { status: 204 };
    },
    Subscribe([topicName, name], xml) {
      topicOf(topicName);
      const defaults = { NotifyStrategy: "BACKOFF_RETRY", NotifyContentFormat: "XML" };
      const row = settingsOf({ Endpoint: undefined, FilterTag: undefined, ...defaults }, xml);
      if (!row.Endpoint) refuse(400, "EndpointInvalid");
      const at = `${topicName}/${name}`;
      return create(subscriptions, at, { topicName, settings: row }, "SubscriptionAlreadyExist");
    },
    SetSubscriptionAttributes(names, xml) {
      const subscription = subscriptionOf(names);
      const { NotifyStrategy, ...others } = fieldsOf(xml);
      if (Object.keys(others).length) refuse(400, "InvalidArgument");
      Object.assign(subscription.settings, { NotifyStrategy });
      return { status: 204 };
    },
    GetSubscriptionAttributes(names) {
      const { settings: row } = subscriptionOf(names);
      const [TopicName, SubscriptionName] = names;
      return { body: document("Subscription", xmlOf({ TopicName, SubscriptionName, ...row })) };
    },
    Unsubscribe(names) {
      subscriptionOf(names);
      subscriptions.delete(names.join("/"));
      return { status: 204 };
    },
    SendMessage([name], xml) {
      const { MessageBody, DelaySeconds } = fieldsOf(xml);
      return {
        status: 201,
        body: document("Message", xmlOf(enqueue(queueOf(name), MessageBody, DelaySeconds))),
      };
    },
    BatchSendMessage([name], xml) {
      const queue = queueOf(name);
      let failed = false;
      const answers = [...xml.matchAll(/<Message>(.*?)<\/Message>/gs)].map(([, entry], index) => {
        const ErrorCode = settings.refusedMessages[index];
        if (ErrorCode) {
          failed = true;
          return `<Message>${xmlOf({ ErrorCode, ErrorMessage: "refused" })}</Message>`;
        }
        const { MessageBody, DelaySeconds } = fieldsOf(entry);
        return `<Message>${xmlOf(enqueue(queue, MessageBody, DelaySeconds))}</Message>`;
      });
      // One refused message makes the whole answer an error.
      return { status: failed ? 500 : 201, body: document("Messages", answers.join("")) };
    },
    ReceiveMessage: ([name]) => ({ body: document("Message", receive(queueOf(name), 1)[0]) }),
    BatchReceiveMessage([name], _, query) {
      const count = Number(query.get("numOfMessages"));
      if (!(count >= 1 && count <= 16)) refuse(400, "InvalidArgument");
      const messages = receive(queueOf(name), count).map((m) => `<Message>${m}</Message>`);
      return { body: document("Messages", messages.join("")) };
    },
    DeleteMessage([name], _, __, search) {
      const queue = queueOf(name);
      const handle = search.replace("ReceiptHandle=", "");
      const at = queue.messages.findIndex((m) => m.ReceiptHandle === handle);
      if (at < 0) refuse(400, "ReceiptHandleError");
      if (queue.messages[at].NextVisibleTime <= Date.now()) refuse(404, "MessageNotExist");
      queue.messages.splice(at, 1);
      return { status: 204 };
    },
    PublishMessage([name], xml) {
      topicOf(name);
      const { MessageBody, MessageTag } = fieldsOf(xml);
      deliver(name, MessageBody, MessageTag);
      const MessageId = `${md5(String(next("message")))}-1`;
      return {
        status: 201,
        body: document("Message", xmlOf({ MessageId, MessageBodyMD5: md5(MessageBody) })),
      };
    },
  };

  // Log Service -----------------------------------------------------------------------------
  const storeOf = (project, name) => find(project.logstores, name, "LogStoreNotExist");
  const search = (logs, query) => {
    const [filter] = query.split("|");
    const [, field, value] = /^\s*(\w+)\s*:\s*"?([^"]*?)"?\s*$/.exec(filter) ?? [];
    return field ? logs.filter((log) => log[field] === value) : logs;
  };
  const sls = {
    CreateProject(_, { projectName, ...row }) {
      if (projects.has(projectName)) refuse(400, "ProjectAlreadyExist");
      const hidden = settings.hiddenReads;
      projects.set(projectName, { projectName, ...row, logstores: new Map(), hidden });
    },
    GetProject: ({ project }) => ({
      ...without(project, "logstores", "hidden"),
      region,
      owner: account,
      status: "Normal",
    }),
    UpdateProject({ project }, { description }) {
      project.description = description;
    },
    DeleteProject({ project }) {
      projects.delete(project.projectName);
    },
    CreateLogStore({ project }, { logstoreName, shardCount, ...row }) {
      if (project.logstores.has(logstoreName)) refuse(400, "LogStoreAlreadyExist");
      const hidden = settings.hiddenReads;
      project.logstores.set(logstoreName, {
        row: { ...row, logstoreName, shardCount },
        logs: [],
        hidden,
      });
    },
    GetLogStore: ({ store }) => store.row,
    UpdateLogStore({ store }, changes) {
      if ("shardCount" in changes) refuse(400, "ParameterInvalid");
      Object.assign(store.row, changes);
    },
    DeleteLogStore({ project, store }) {
      project.logstores.delete(store.row.logstoreName);
    },
    CreateIndex({ store }, index) {
      if (store.index) refuse(400, "IndexAlreadyExist");
      store.index = index;
    },
    GetIndex: ({ store }) => store.index ?? refuse(404, "IndexConfigNotExist"),
    UpdateIndex({ store }, index) {
      if (!store.index) refuse(404, "IndexConfigNotExist");
      store.index = index;
    },
    DeleteIndex({ store }) {
      if (!store.index) refuse(404, "IndexConfigNotExist");
      delete store.index;
    },
    PutLogs({ store }, bytes, headers) {
      if (headers["content-type"] !== "application/x-protobuf") refuse(400, "InvalidContentType");
      if (headers["x-log-compresstype"] !== "lz4") refuse(400, "InvalidCompressType");
      const group = readLogGroup(unpackLz4(bytes, Number(headers["x-log-bodyrawsize"])));
      for (const { time, contents } of group.logs)
        store.logs.push({
          ...Object.fromEntries(contents),
          ...Object.fromEntries(group.tags.map(([name, value]) => ["__tag__:" + name, value])),
          __time__: String(time),
          __topic__: group.topic ?? "",
          __source__: group.source ?? "",
        });
    },
    GetLogsV2({ store }, request) {
      if (!store.index) refuse(400, "IndexConfigNotExist");
      const { from, to, query = "", topic = "", line = 100, offset = 0, reverse } = request;
      const inTime = store.logs.filter(
        (log) => Number(log.__time__) >= from && Number(log.__time__) < to,
      );
      const found = search(inTime, query).filter((log) => !topic || log.__topic__ === topic);
      const ordered = reverse ? found.toReversed() : found;
      const data = query.includes("|")
        ? [{ count: String(found.length) }]
        : ordered.slice(offset, offset + line);
      const progress = settings.incompleteSearch ? "Incomplete" : "Complete";
      return { meta: { progress, count: data.length, processedRows: found.length }, data };
    },
  };

  /** @typedef {{ status: number, body: string | Uint8Array | null, headers?: Record<string, string> }} Answer */
  const rpc = { kms, cas, cr, ...network.tables };
  const isXml = (service) => service === "mns";
  /** An error the way each service writes it. @returns {Answer} */
  const failure = (service, status, code) => {
    if (isXml(service))
      return {
        status,
        body: document(
          "Error",
          xmlOf({ Code: code, Message: "refused", RequestId: "mock", HostId: "mock" }),
        ),
        headers: { "x-mns-request-id": "mock" },
      };
    if (service === "sls")
      return {
        status,
        body: JSON.stringify({ errorCode: code, errorMessage: "refused" }),
        headers: { "x-log-requestid": "mock" },
      };
    const refused = service === "cr" ? { IsSuccess: false } : {};
    return {
      status,
      body: JSON.stringify({ Code: code, Message: "refused", RequestId: "mock", ...refused }),
    };
  };
  /** @param {string} service @param {() => Answer} answer @returns {Answer} */
  const guarded = (service, answer) => {
    try {
      return answer();
    } catch (cause) {
      if (cause instanceof Refusal) return failure(service, cause.status, cause.code);
      throw cause;
    }
  };
  return {
    settings,
    keys,
    aliases,
    secrets,
    queues,
    topics,
    subscriptions,
    projects,
    certificates,
    namespaces,
    repositories,
    net: network.net,
    rules: network.rules,
    caches: network.caches,
    domains: network.domains,
    dns: network.dns,
    addKey,
    failure,
    /** Whether there is a working copy of an RPC service. @param {string} service */
    has: (service) => Object.hasOwn(rpc, service),
    /** The full name of a resource. DNS is the same in every region. */
    arnOf: (service, resource) =>
      service === "alidns" ? `acs:alidns::${account}:${resource}` : arn(service, resource),
    /**
     * The permissions an RPC request needs. Some name their target by an ID.
     * @param {string} service
     * @param {string} action
     * @param {Record<string, string>} form
     */
    needsOf(service, action, form) {
      const known = { ...form };
      if (action === "Decrypt") {
        const [id] = guardedOr(() => sealedWith(form.CiphertextBlob), ["?"]);
        known.KeyId = id;
      }
      if (service === "alidns") known.DomainName ??= network.dns.get(form.RecordId)?.DomainName;
      if (service === "vpc")
        known.RouteTableId ??= network.net.get(form.RouteEntryId)?.RouteTableId;
      if (action.endsWith("Alias")) known.KeyId ??= aliases.get(form.AliasName)?.KeyId;
      known.EncryptionKeyId ??= secrets.get(form.SecretName)?.EncryptionKeyId;
      // RAM checks the key itself, also when the request names it by an alias.
      for (const name of ["KeyId", "EncryptionKeyId"])
        known[name] = aliases.get(known[name])?.KeyId ?? known[name];
      if (action.endsWith("Repository") && form.RepoId) {
        const row = [...repositories.values()].find((r) => r.RepoId === form.RepoId);
        Object.assign(known, {
          RepoNamespaceName: row?.RepoNamespaceName,
          RepoName: row?.RepoName,
        });
      }
      return rpcNeeds(service, action, known);
    },
    /**
     * Answer a request to one of the RPC services.
     * @param {string} service
     * @param {string} action
     * @param {Record<string, string>} form
     * @returns {Answer}
     */
    rpc: (service, action, form) =>
      guarded(service, () => {
        const data = rpc[service][action](form) ?? {};
        const accepted = service === "cr" ? { IsSuccess: true, Code: "success" } : {};
        return { status: 200, body: JSON.stringify({ RequestId: "mock", ...accepted, ...data }) };
      }),
    /**
     * Answer a request to Message Service.
     * @param {Parameters<typeof mnsOperation>[0]} request
     * @returns {Answer}
     */
    mns: (request) =>
      guarded("mns", () => {
        const { operation, names } = mnsOperation(request);
        const { body } = request;
        const xml = typeof body === "string" ? body : new TextDecoder().decode(body);
        const query = new URLSearchParams(request.search);
        const answer = mns[operation](names, xml, query, request.search);
        return { status: 200, body: null, headers: { "x-mns-request-id": "mock" }, ...answer };
      }),
    /**
     * Answer a request to Log Service.
     * @param {Parameters<typeof mnsOperation>[0] & { host: string, headers: Record<string, unknown> }} request
     * @returns {Answer}
     */
    sls: ({ host, headers, ...request }) =>
      guarded("sls", () => {
        const name = projectOf(host, region);
        const { operation, names } = slsOperation({ ...request, project: name });
        const project = name && find(projects, name, "ProjectNotExist");
        const store = names.length ? storeOf(project, names[0]) : undefined;
        const { body } = request;
        const sent =
          operation === "PutLogs" || !body.length
            ? body
            : JSON.parse(typeof body === "string" ? body : new TextDecoder().decode(body));
        const data = sls[operation]({ project, store }, sent, headers);
        const id = { "x-log-requestid": "mock" };
        if (!data) return { status: 200, body: "", headers: id };
        const text = JSON.stringify(data);
        // Log Service packs the logs it returns, and says so in a header of its own.
        return operation === "GetLogsV2"
          ? { status: 200, body: gzipSync(text), headers: { ...id, "x-log-compresstype": "gzip" } }
          : { status: 200, body: text, headers: id };
      }),
  };
}
/** @template T @param {() => T} read @param {T} otherwise */
function guardedOr(read, otherwise) {
  try {
    return read();
  } catch {
    return otherwise;
  }
}
