// @effect-diagnostics nodeBuiltinImport:off -- Shared with the standalone launcher, which has no Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { decodeServiceUnit, serviceUnitBaseDirOf } from "./serviceProtocol.ts";
import { acquireServiceSelectionLock } from "./serviceSelectionLock.ts";

/**
 * macOS records privacy grants (Files & Folders, Full Disk Access, Automation) for a bare
 * executable under its path, and charges everything the service runs to the program launchd
 * started. A launch agent that starts `versions/<version>/t3` is a new app after every update and
 * asks for everything again, so it starts this copy instead, which keeps one path.
 */
export const launchAgentProgramPath = (baseDir: string) =>
  NodePath.join(baseDir, "runtime", "service", "t3");

const runtimeProgramPath = (baseDir: string, version: string) =>
  NodePath.join(baseDir, "runtime", "versions", version, "t3");

const wholeSeconds = (ms: number) => Math.floor(ms / 1000);

async function isCopyOf(source: string, program: string): Promise<boolean> {
  const [from, to] = await Promise.all([
    NodeFSP.stat(source),
    NodeFSP.stat(program).catch(() => undefined),
  ]);
  return (
    to !== undefined &&
    to.size === from.size &&
    wholeSeconds(to.mtimeMs) === wholeSeconds(from.mtimeMs)
  );
}

async function replaceDurably(
  target: string,
  write: (tempPath: string) => Promise<void>,
): Promise<void> {
  const directory = NodePath.dirname(target);
  await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
  const tempPath = NodePath.join(
    directory,
    `.${NodePath.basename(target)}.${NodeCrypto.randomUUID()}`,
  );
  try {
    await write(tempPath);
    const file = await NodeFSP.open(tempPath, "r+");
    await file.sync().finally(() => file.close());
    await NodeFSP.rename(tempPath, target);
    const parent = await NodeFSP.open(directory, "r");
    await parent.sync().finally(() => parent.close());
  } finally {
    await NodeFSP.rm(tempPath, { force: true });
  }
}

/**
 * Makes the launch agent's program a copy of `version`'s executable; false when it already is one.
 * Replacing it unlinks the file a running launcher was started from, and macOS then cannot tell
 * whose grants its processes use, so call this only while no launcher runs from it.
 */
export async function syncLaunchAgentProgram(baseDir: string, version: string): Promise<boolean> {
  const source = runtimeProgramPath(baseDir, version);
  const program = launchAgentProgramPath(baseDir);
  if (await isCopyOf(source, program)) return false;
  const { mtimeMs } = await NodeFSP.stat(source);
  await replaceDurably(program, async (tempPath) => {
    await NodeFSP.copyFile(source, tempPath, NodeFSP.constants.COPYFILE_FICLONE);
    // The copy is recognised by its size and modification time.
    await NodeFSP.utimes(tempPath, wholeSeconds(mtimeMs), wholeSeconds(mtimeMs));
  });
  return true;
}

// The launch agent's PATH may name a versions directory too; only the program precedes this argument.
const VERSIONED_PROGRAM =
  /(<string>[^<]*?\/runtime\/)versions\/[^/<]+(\/t3<\/string>\s*<string>__service-launcher<\/string>)/;

/**
 * Points a launch agent that an earlier release wrote at the unversioned program, from its next
 * start on. That launcher only ever repoints one version's path to another, so it leaves this be.
 */
export async function adoptLaunchAgentProgram(input: {
  readonly baseDir: string;
  readonly version: string;
  readonly unitPath: string;
}): Promise<boolean> {
  const release = await acquireServiceSelectionLock(input.unitPath);
  try {
    const contents = decodeServiceUnit(await NodeFSP.readFile(input.unitPath));
    const adopted = contents.replace(VERSIONED_PROGRAM, "$1service$2");
    const installedBaseDir = serviceUnitBaseDirOf(contents);
    if (adopted === contents || installedBaseDir === undefined) return false;
    const real = (directory: string) =>
      NodeFSP.realpath(directory).catch(() => NodePath.resolve(directory));
    if ((await real(installedBaseDir)) !== (await real(input.baseDir))) return false;
    await syncLaunchAgentProgram(input.baseDir, input.version);
    await replaceDurably(input.unitPath, (tempPath) =>
      NodeFSP.writeFile(tempPath, adopted, { mode: 0o600 }),
    );
    return true;
  } finally {
    release();
  }
}
