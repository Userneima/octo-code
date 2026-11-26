import { WS_METHODS } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";

export function createShellEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    openInEditor: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:shell:open-in-editor",
      tag: WS_METHODS.shellOpenInEditor,
    }),
    /** Fork: the Obsidian vault holding a path, read from Obsidian's vault list each time. */
    obsidianVault: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:shell:obsidian-vault",
      tag: WS_METHODS.shellObsidianVault,
      staleTimeMs: 0,
    }),
  };
}
