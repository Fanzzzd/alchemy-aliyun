import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import { isResource, type ResourceLike } from "alchemy/Resource";
import { CurrentRuntimeContext, RuntimeContext } from "alchemy/RuntimeContext";
import { Effect } from "effect";
import { invalid, type AliyunValidationError } from "./Errors.js";

/** The name a binding argument has in a binding label. */
export const labelOf = (value: unknown, fallback: unknown): string =>
  isResource(value) ? (value as ResourceLike).LogicalId : String(fallback);

/** Apply `change` to a value that may still be a resource attribute. */
export const mapInput = <A, B>(value: Input<A>, change: (value: A) => B): Input<B> =>
  Output.isOutput(value)
    ? (Output.map(value as Output.Output<A>, change) as Input<B>)
    : change(value as A);

/**
 * Read a value at request time that is a resource attribute at deploy time.
 * A host with a runtime context carries the attribute in its environment. A
 * plain value passes through, so code outside a stack can name its target.
 */
export const attribute = <A>(value: Input<A>): Effect.Effect<Attribute<A>> =>
  CurrentRuntimeContext.pipe(
    Effect.flatMap((runtime): Effect.Effect<Attribute<A>> => {
      if (!Output.isOutput(value)) return Effect.succeed(Effect.succeed(value as A));
      const output = value as Output.Output<A, never>;
      return runtime
        ? output.asEffect().pipe(Effect.provideService(RuntimeContext, runtime))
        : Effect.succeed(
            Effect.fail(
              invalid(
                `${output.toString()} has no value here. Pass the resource's name and region instead of the resource`,
              ),
            ),
          );
    }),
  );
/** A value a request reads just before it is sent. */
export type Attribute<A> = Effect.Effect<A, AliyunValidationError>;
