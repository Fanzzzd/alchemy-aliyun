import { Layer } from "effect";
import { AddDomainRecordHttp } from "./AddDomainRecordHttp.js";
import { DescribeDomainRecordsHttp } from "./DescribeDomainRecordsHttp.js";

/** Every DNS binding. */
export const bindings = Layer.mergeAll(DescribeDomainRecordsHttp, AddDomainRecordHttp);
