import { Effect } from "effect";
import { slsArn } from "../Arn.js";
import { attribute, labelOf } from "../BindingSupport.js";
import { invalid, AliyunNotFoundError } from "../Errors.js";
import type { Input } from "alchemy/Input";
import type { Logstore } from "./Logstore.js";

/** A logstore outside the stack, or one a running function knows by name. */
export interface LogstoreRef {
  projectName: string;
  logstoreName: string;
  /** @default the ambient region */
  region?: string;
  /** Its ACS resource name. Without it a grant covers these names in any region and account. */
  arn?: string;
}
/** What a log binding works on. */
export type LogstoreTarget = Logstore | LogstoreRef;
export const logstoreLabel = (store: LogstoreTarget) =>
  labelOf<LogstoreRef>(store, (ref) => ref.arn ?? `${ref.projectName}/${ref.logstoreName}`);
export const logstoreResource = (projectName: string, logstoreName: string) =>
  `project/${projectName}/logstore/${logstoreName}`;
export const logstoreArn = (store: LogstoreTarget): Input<string> =>
  store.arn ??
  slsArn("*", "*", logstoreResource(String(store.projectName), String(store.logstoreName)));
/** Read a logstore's names and region at request time. */
export const locateLogstore = Effect.fn(function* (store: LogstoreTarget) {
  const project = yield* attribute<string>(store.projectName);
  const logstore = yield* attribute<string>(store.logstoreName);
  const region = yield* attribute<string | undefined>(store.region);
  return Effect.all({ project, logstore, region }).pipe(
    Effect.tap((target) => checkNames(target.project, target.logstore)),
  );
});

/** Check the names before they become a host and a path. */
export const checkNames = (projectName: string, logstoreName?: string) =>
  !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(projectName)
    ? Effect.fail(
        invalid(
          "A project name is 3 to 63 lowercase letters, digits or -, and does not start or end with -",
        ),
      )
    : logstoreName !== undefined && !/^[a-z0-9][a-z0-9_-]{0,61}[a-z0-9]$/.test(logstoreName)
      ? Effect.fail(
          invalid(
            "A logstore name is 2 to 63 lowercase letters, digits, - or _, and starts and ends with a letter or digit",
          ),
        )
      : Effect.void;
/** Whether a parent that was just created has not reached every server yet. */
export const isUnknownParent = (error: unknown) =>
  error instanceof AliyunNotFoundError && /^(?:Project|LogStore)NotExist$/i.test(error.code);
