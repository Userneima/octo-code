import type { ObsidianVaultLookupResult } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

// Fork: `obsidian://open?path=` shows "Vault not found" for files outside every vault,
// so Obsidian is offered only for paths a registered vault holds.
const ObsidianConfig = Schema.Struct({
  vaults: Schema.Record(Schema.String, Schema.Struct({ path: Schema.String })),
});
const decodeObsidianConfig = Schema.decodeUnknownEffect(Schema.fromJsonString(ObsidianConfig));

export const obsidianConfigPath = (path: Path.Path, home: string) =>
  path.join(home, "Library", "Application Support", "obsidian", "obsidian.json");

export const findObsidianVault = Effect.fn("obsidianVaults.findObsidianVault")(function* (
  targetPath: string,
): Effect.fn.Return<ObsidianVaultLookupResult, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const isDirectory = yield* fs.stat(targetPath).pipe(
    Effect.map((info) => info.type === "Directory"),
    Effect.orElseSucceed(() => false),
  );
  const none = { vaultPath: null, isDirectory };
  const home = yield* HostProcess.HomeDirectory;
  if ((yield* HostProcess.Platform) !== "darwin" || !home) return none;
  const config = yield* fs.readFileString(obsidianConfigPath(path, home)).pipe(
    Effect.flatMap(decodeObsidianConfig),
    Effect.orElseSucceed(() => null),
  );
  if (config === null) return none;
  // Match the way Obsidian resolves `open?path=`: it runs `path.resolve` on the target (so `..`
  // segments count by where they land), then takes the vault whose path, as stored, is a
  // literal, case-sensitive prefix ending at a separator, without resolving symlinks.
  const target = path.resolve(targetPath);
  for (const vault of Object.values(config.vaults)) {
    const root = vault.path;
    if (root !== "" && (target === root || target.startsWith(root + path.sep))) {
      return { vaultPath: vault.path, isDirectory };
    }
  }
  return none;
});
