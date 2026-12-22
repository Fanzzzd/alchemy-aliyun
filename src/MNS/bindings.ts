import { Layer } from "effect";
import { BatchSendMessageHttp } from "./BatchSendMessageHttp.js";
import { DeleteMessageHttp } from "./DeleteMessageHttp.js";
import { PublishMessageHttp } from "./PublishMessageHttp.js";
import { ReceiveMessageHttp } from "./ReceiveMessageHttp.js";
import { SendMessageHttp } from "./SendMessageHttp.js";

/** Every MNS binding. Provide a single `*Http` layer instead to keep a bundle small. */
export const bindings = Layer.mergeAll(
  SendMessageHttp,
  BatchSendMessageHttp,
  ReceiveMessageHttp,
  DeleteMessageHttp,
  PublishMessageHttp,
);
