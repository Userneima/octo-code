import type { ObsidianVaultLookupResult } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

// Fork: `obsidian://open?path=` shows "Vault not found" for files outside every vault,
// so the "Open with → Obsidian" entry is enabled only for paths a registered vault holds.
const ObsidianConfig = Schema.Struct({
  vaults: Schema.Record(Schema.String, Schema.Struct({ path: Schema.String })),
});
const decodeObsidianConfig = Schema.decodeUnknownEffect(Schema.fromJsonString(ObsidianConfig));

export const obsidianConfigPath = (path: Path.Path, home: string) =>
  path.join(home, "Library", "Application Support", "obsidian", "obsidian.json");

export const findObsidianVault = Effect.fn("obsidianVaults.findObsidianVault")(function* (
  targetPath: string,
): Effect.fn.Return<ObsidianVaultLookupResult, never, FileSystem.FileSystem | Path.Path> {
  const none = { vaultPath: null };
  const home = yield* HostProcess.HomeDirectory;
  if ((yield* HostProcess.Platform) !== "darwin" || !home) return none;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* fs.readFileString(obsidianConfigPath(path, home)).pipe(
    Effect.flatMap(decodeObsidianConfig),
    Effect.orElseSucceed(() => null),
  );
  if (config === null) return none;
  // Symlinked vaults or targets resolve to the same real folder; a missing path keeps its lexical form.
  const canonical = (value: string) =>
    fs.realPath(path.resolve(value)).pipe(Effect.orElseSucceed(() => path.resolve(value)));
  // macOS volumes are case-insensitive by default.
  const fold = (value: string) => value.normalize("NFC").toLowerCase();
  const target = fold(yield* canonical(targetPath));
  for (const vault of Object.values(config.vaults)) {
    const root = fold(yield* canonical(vault.path));
    if (target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) {
      return { vaultPath: vault.path };
    }
  }
  return none;
});
