import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { findObsidianVault, obsidianConfigPath } from "./obsidianVaults.ts";

const setup = Effect.fn(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-obsidian-vaults-" });
  const vault = path.join(home, "Notes Vault");
  yield* fs.makeDirectory(path.join(vault, "日记"), { recursive: true });
  yield* fs.writeFileString(path.join(vault, "日记", "today.md"), "# today\n");
  yield* fs.makeDirectory(path.join(home, "Developer", "repo"), { recursive: true });
  yield* fs.writeFileString(path.join(home, "Developer", "repo", "todo.md"), "# todo\n");
  // A sibling whose name extends the vault's must not count as inside it.
  yield* fs.makeDirectory(path.join(home, "Notes Vault 2"), { recursive: true });
  yield* fs.symlink(vault, path.join(home, "vault-link"));
  const writeConfig = (vaults: Record<string, { path: string }>) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(obsidianConfigPath(path, home)), { recursive: true });
      yield* fs.writeFileString(obsidianConfigPath(path, home), JSON.stringify({ vaults }));
    });
  const lookup = (targetPath: string, platform: NodeJS.Platform = "darwin") =>
    findObsidianVault(targetPath).pipe(
      Effect.provideService(HostProcess.Platform, platform),
      Effect.provideService(HostProcess.HomeDirectory, home),
    );
  return { path, home, vault, writeConfig, lookup };
});

it.effect("finds the vault holding a file or folder by its literal path", () =>
  Effect.gen(function* () {
    const { path, vault, writeConfig, lookup } = yield* setup();
    yield* writeConfig({ a: { path: vault } });

    assert.deepEqual(yield* lookup(path.join(vault, "日记", "today.md")), {
      vaultPath: vault,
      isDirectory: false,
    });
    assert.deepEqual(yield* lookup(vault), { vaultPath: vault, isDirectory: true });
    // Obsidian compares the stored vault path as is, so a trailing separator matches nothing.
    yield* writeConfig({ a: { path: vault + path.sep } });
    assert.deepEqual(yield* lookup(path.join(vault, "日记")), {
      vaultPath: null,
      isDirectory: true,
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// Obsidian matches `open?path=` against vault paths literally; anything looser would send a
// path Obsidian answers with "Vault not found".
it.effect("does not count symlinked, differently cased, or sibling paths as inside a vault", () =>
  Effect.gen(function* () {
    const { path, home, vault, writeConfig, lookup } = yield* setup();
    yield* writeConfig({ a: { path: vault } });
    const outside = (target: string, isDirectory = false) =>
      Effect.map(lookup(target), (result) =>
        assert.deepEqual(result, { vaultPath: null, isDirectory }),
      );

    yield* outside(path.join(home, "vault-link", "日记", "today.md"));
    yield* outside(path.join(home, "notes vault", "日记", "today.md"));
    yield* outside(path.join(home, "Notes Vault 2", "x.md"));
    yield* outside(path.join(home, "Notes Vault 2"), true);
    yield* outside(path.join(home, "Developer", "repo", "todo.md"));
    yield* outside(path.join(home, "Developer", "repo"), true);

    yield* writeConfig({ a: { path: path.join(home, "vault-link") } });
    yield* outside(path.join(vault, "日记", "today.md"));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// Obsidian runs `path.resolve` on the target before the prefix match, so `..` segments count by
// where they land, not by how the path starts. (`path.join` would normalize them away here.)
it.effect("resolves `..` in the target the way Obsidian does", () =>
  Effect.gen(function* () {
    const { path, home, vault, writeConfig, lookup } = yield* setup();
    yield* writeConfig({ a: { path: vault } });
    const sep = path.sep;

    assert.deepEqual(yield* lookup(`${vault}${sep}..${sep}Developer${sep}repo${sep}todo.md`), {
      vaultPath: null,
      isDirectory: false,
    });
    assert.deepEqual(
      yield* lookup(`${home}${sep}Developer${sep}..${sep}Notes Vault${sep}日记${sep}today.md`),
      { vaultPath: vault, isDirectory: false },
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("finds no vault when Obsidian's vault list is missing or unreadable", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { path, home, vault, lookup } = yield* setup();
    const file = path.join(vault, "日记", "today.md");

    assert.deepEqual(yield* lookup(file), { vaultPath: null, isDirectory: false });
    yield* fs.makeDirectory(path.dirname(obsidianConfigPath(path, home)), { recursive: true });
    yield* fs.writeFileString(obsidianConfigPath(path, home), "{not json");
    assert.deepEqual(yield* lookup(file), { vaultPath: null, isDirectory: false });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("finds no vault off macOS, where Obsidian is not offered", () =>
  Effect.gen(function* () {
    const { path, vault, writeConfig, lookup } = yield* setup();
    yield* writeConfig({ a: { path: vault } });

    assert.deepEqual(yield* lookup(path.join(vault, "日记", "today.md"), "linux"), {
      vaultPath: null,
      isDirectory: false,
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
