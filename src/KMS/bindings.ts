import { Layer } from "effect";
import { DecryptHttp } from "./DecryptHttp.js";
import { EncryptHttp } from "./EncryptHttp.js";
import { GenerateDataKeyHttp } from "./GenerateDataKeyHttp.js";
import { GetSecretValueHttp } from "./GetSecretValueHttp.js";
import { PutSecretValueHttp } from "./PutSecretValueHttp.js";

/** Every KMS binding. Provide a single `*Http` layer instead to keep a bundle small. */
export const bindings = Layer.mergeAll(
  EncryptHttp,
  DecryptHttp,
  GenerateDataKeyHttp,
  GetSecretValueHttp,
  PutSecretValueHttp,
);
