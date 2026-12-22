---
"alchemy-aliyun": minor
---

Add KMS, Message Service, Log Service, certificates and Container Registry.

- `KMS.Key`, `KMS.Alias` and `KMS.Secret`, with the bindings `KMS.Encrypt`, `KMS.Decrypt`, `KMS.GenerateDataKey`, `KMS.GetSecretValue` and `KMS.PutSecretValue`. Deleting a key schedules its deletion, and a deleted secret can be restored unless `forceDeleteWithoutRecovery` is `true`. `KMS.Decrypt` refuses the data of any key but its own. The bindings of a secret with an `encryptionKeyId` also get the permission they need on that key.
- `Aliyun.Secrets` loads the secrets of a stack from KMS Secrets Manager.
- `MNS.Queue`, `MNS.Topic` and `MNS.Subscription`, with the bindings `MNS.SendMessage`, `MNS.BatchSendMessage`, `MNS.ReceiveMessage`, `MNS.DeleteMessage` and `MNS.PublishMessage`. Receiving is not repeated without a clear answer, because it hides messages.
- `SLS.Project`, `SLS.Logstore` and `SLS.Index`, with the bindings `SLS.PutLogs` and `SLS.GetLogs`.
- `CAS.Certificate`, which `FC.CustomDomain` takes as `certConfig`.
- `CR.Namespace` and `CR.Repository` for Enterprise Edition, with the binding `CR.GetAuthorizationToken`.
- `FC.Function` with a `logConfig` gives its role `log:PostLogStoreLogs` on that logstore, if the role is its own or takes the permissions of bindings.
- `signMnsRequest`, `signSlsRequest`, and `Arn` helpers for the new services.
- New subpaths `./KMS`, `./MNS`, `./SLS`, `./CAS` and `./CR`.
- Fixed: a function bound to two functions of the same name in different regions, both given by ARN, got `fc:InvokeFunction` on one of them only.
