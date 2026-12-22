import { Layer } from "effect";
import { GetLogsHttp } from "./GetLogsHttp.js";
import { PutLogsHttp } from "./PutLogsHttp.js";

/** Every SLS binding. Provide a single `*Http` layer instead to keep a bundle small. */
export const bindings = Layer.mergeAll(PutLogsHttp, GetLogsHttp);
