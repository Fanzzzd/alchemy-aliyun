import * as Alchemy from "alchemy";
import * as Aliyun from "alchemy-aliyun";
import { Effect } from "effect";

export default Alchemy.Stack(
  "basic-oss",
  {
    providers: Aliyun.providers(),
    state: Aliyun.state({ autoBootstrap: true }),
  },
  Effect.gen(function* () {
    const uploads = yield* Aliyun.OSS.Bucket("Uploads", {
      region: "cn-hongkong",
    });

    return {
      bucket: uploads.bucketName,
      internalEndpoint: uploads.internalEndpoint,
      publicEndpoint: uploads.publicEndpoint,
    };
  }),
);
