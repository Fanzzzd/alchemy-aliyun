import { Layer } from "effect";
import { CopyObjectHttp } from "./CopyObjectHttp.js";
import { DeleteObjectHttp } from "./DeleteObjectHttp.js";
import { DeleteObjectsHttp } from "./DeleteObjectsHttp.js";
import { GetObjectHttp } from "./GetObjectHttp.js";
import { HeadObjectHttp } from "./HeadObjectHttp.js";
import { ListObjectsV2Http } from "./ListObjectsV2Http.js";
import { PresignGetObjectHttp } from "./PresignGetObjectHttp.js";
import { PresignPutObjectHttp } from "./PresignPutObjectHttp.js";
import { PutObjectHttp } from "./PutObjectHttp.js";

/** Every OSS binding. Provide a single `*Http` layer instead to keep a bundle small. */
export const bindings = Layer.mergeAll(
  GetObjectHttp,
  HeadObjectHttp,
  PutObjectHttp,
  DeleteObjectHttp,
  DeleteObjectsHttp,
  ListObjectsV2Http,
  CopyObjectHttp,
  PresignGetObjectHttp,
  PresignPutObjectHttp,
);
