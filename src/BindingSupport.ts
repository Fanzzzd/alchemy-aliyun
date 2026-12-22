import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import { isResource, type ResourceLike } from "alchemy/Resource";
import { CurrentRuntimeContext, RuntimeContext } from "alchemy/RuntimeContext";
import { Effect, Option } from "effect";
import { AliyunEnvironment } from "./Environment.js";
import { invalid, type AliyunValidationError } from "./Errors.js";

/**
 * The name a target has in a binding label. A label stands for one grant, so `nameOf`
 * has to tell apart what the grant does: it is the ACS resource name if there is one.
 * A resource goes by its logical ID, since its attributes have no values yet.
 */
export const labelOf = <Reference extends object>(
  target: ResourceLike | Reference,
  nameOf: (reference: Reference) => string,
): string => (isResource(target) ? target.LogicalId : nameOf(target as Reference));

/**
 * The account that deploys. A grant on something that only has a name says this, and not `*`,
 * which would be every account.
 */
export const deployAccount: Output.Output<string> = Output.fromEffect(
  Effect.gen(function* () {
    const client = yield* Effect.serviceOption(AliyunEnvironment);
    if (Option.isNone(client))
      return yield* invalid("A grant needs the account that deploys, and there is none");
    const { accountId } = yield* client.value();
    return yield* accountId;
  }).pipe(Effect.orDie),
);

/** Apply `change` to a value that may still be a resource attribute. */
export const mapInput = <A, B>(value: Input<A>, change: (value: A) => B): Input<B> =>
  Output.isOutput(value)
    ? (Output.map(value as Output.Output<A>, change) as Input<B>)
    : change(value as A);

/** The same for two values. */
export const mapInputs = <A, B, C>(
  first: Input<A>,
  second: Input<B>,
  change: (first: A, second: B) => C,
): Input<C> =>
  Output.isOutput(first) || Output.isOutput(second)
    ? (Output.map(Output.all(Output.asOutput(first as A), Output.asOutput(second as B)), ([a, b]) =>
        change(a as A, b as B),
      ) as Input<C>)
    : change(first as A, second as B);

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
