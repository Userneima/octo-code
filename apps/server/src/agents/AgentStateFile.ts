import { AgentError } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";

const isAgentError = Schema.is(AgentError);

const ioError = (message: string, cause: unknown) =>
  new AgentError({
    reason: "io",
    message: cause instanceof Error ? `${message}: ${cause.message}` : message,
  });

/**
 * One JSON file under the managed agents folder. A file that exists but cannot be read is never
 * overwritten: reads fall back to `empty` and every write fails until someone repairs it.
 */
export const open = Effect.fn("AgentStateFile.open")(function* <A, I>(
  fileName: string,
  schema: Schema.Codec<A, I>,
  empty: A,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const filePath = path.join(config.agentsDir, fileName);
  const json = Schema.fromJsonString(schema);
  const decode = Schema.decodeUnknownEffect(json);
  const encode = Schema.encodeEffect(json);

  const exists = yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => true));
  const loaded = !exists
    ? { value: empty, unreadable: false }
    : yield* fs.readFileString(filePath).pipe(
        Effect.flatMap(decode),
        Effect.map((value) => ({ value, unreadable: false })),
        Effect.catch((cause) =>
          Effect.logWarning(`Could not read ${fileName}; it will not be overwritten`, {
            filePath,
            cause,
          }).pipe(Effect.as({ value: empty, unreadable: true })),
        ),
      );

  const write = Effect.fn("AgentStateFile.write")(
    function* (value: A) {
      if (loaded.unreadable) {
        return yield* new AgentError({
          reason: "io",
          message: `${filePath} could not be read, so T3 Code will not replace it. Repair or move the file, then restart.`,
        });
      }
      yield* fs.makeDirectory(config.agentsDir, { recursive: true });
      const tempPath = path.join(config.agentsDir, `.${fileName}.tmp.${yield* random.uuidV4()}`);
      yield* fs.writeFileString(tempPath, `${yield* encode(value)}\n`);
      yield* fs
        .rename(tempPath, filePath)
        .pipe(Effect.tapError(() => fs.remove(tempPath).pipe(Effect.ignore)));
    },
    Effect.mapError((cause) =>
      isAgentError(cause) ? cause : ioError(`Could not save ${fileName}`, cause),
    ),
  );

  return { initial: loaded.value, unreadable: loaded.unreadable, write };
});
