import { BearerConnectionTarget, SshConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  canFallbackLocalFileToPath,
  folderDropTarget,
  localFileLookupCandidates,
  pickLocalFileLookupMatch,
} from "./folderDrop";

const environmentId = EnvironmentId.make("saved-local");
const base = { environmentId, label: "server" };
const savedServer = (httpBaseUrl: string, connectionId = "saved-1") => ({
  target: new BearerConnectionTarget({ ...base, connectionId }),
  httpBaseUrl,
});
const thinClient = {
  localEnvironmentDisabled: true,
  environmentId,
  primaryEnvironmentId: null,
  isDesktopRenderer: true,
  primaryRunsInWsl: false,
};

describe("folderDropTarget", () => {
  it.each([
    [
      "the bundled primary",
      {
        ...thinClient,
        localEnvironmentDisabled: false,
        primaryEnvironmentId: environmentId,
        connection: null,
      },
      "local",
    ],
    [
      "the bundled primary running in WSL",
      {
        ...thinClient,
        localEnvironmentDisabled: false,
        primaryEnvironmentId: environmentId,
        primaryRunsInWsl: true,
        connection: null,
      },
      { wslBackendId: "primary" },
    ],
    [
      "a saved loopback server on desktop",
      { ...thinClient, connection: savedServer("http://127.0.0.1:3773") },
      "local",
    ],
    [
      "a saved LAN server",
      { ...thinClient, connection: savedServer("http://192.168.1.20:3773") },
      "remote",
    ],
    [
      "a saved loopback server in a browser",
      { ...thinClient, isDesktopRenderer: false, connection: savedServer("http://localhost:3773") },
      "remote",
    ],
    [
      "a desktop WSL backend",
      { ...thinClient, connection: savedServer("http://127.0.0.1:3774", "local:wsl:Ubuntu") },
      { wslBackendId: "wsl:Ubuntu" },
    ],
    [
      "a saved LAN server matching the host environment id",
      {
        ...thinClient,
        hostEnvironmentId: environmentId,
        connection: savedServer("http://192.168.1.20:3773"),
      },
      "local",
    ],
    [
      "an SSH forward on loopback",
      {
        ...thinClient,
        connection: {
          target: new SshConnectionTarget({ ...base, connectionId: "ssh-1" }),
          httpBaseUrl: "http://127.0.0.1:41000",
        },
      },
      "remote",
    ],
  ] as const)("targets %s", (_name, input, expected) => {
    expect(folderDropTarget(input)).toEqual(expected);
  });
});

describe("canFallbackLocalFileToPath", () => {
  const allowed = {
    runtimeMode: "full-access" as const,
    runtimeModeCeilingDenial: undefined,
    runtimeModeLimits: [],
    canInsertComposerText: true,
    target: "local" as const,
  };

  it.each([
    ["local full-access", allowed, true],
    ["WSL full-access", { ...allowed, target: { wslBackendId: "wsl:Ubuntu" } }, true],
    ["remote environment", { ...allowed, target: "remote" as const }, false],
    ["auto mode", { ...allowed, runtimeMode: "auto" as const }, false],
    ["supervised mode", { ...allowed, runtimeMode: "approval-required" as const }, false],
    ["auto-accept-edits mode", { ...allowed, runtimeMode: "auto-accept-edits" as const }, false],
    [
      "managed ceiling denial",
      { ...allowed, runtimeModeCeilingDenial: "Org limits threads to Auto." },
      false,
    ],
    [
      "provider folder limit on full-access",
      {
        ...allowed,
        runtimeModeLimits: [{ mode: "full-access" as const, reason: "project-settings" as const }],
      },
      false,
    ],
    ["composer cannot accept text", { ...allowed, canInsertComposerText: false }, false],
  ] as const)("handles %s", (_label, input, expected) => {
    expect(canFallbackLocalFileToPath(input)).toBe(expected);
  });
});

describe("browser drop lookup", () => {
  it("finds the one same-sized file among the usual folders", () => {
    const candidates = localFileLookupCandidates("/Users/me", "clip.mp4");
    expect(candidates).toContain("/Users/me/Downloads/clip.mp4");
    expect(candidates).toContain("/Users/me/clip.mp4");
    expect(localFileLookupCandidates("/Users/me", "../clip.mp4")).toEqual([]);

    const entries = candidates.map((path) =>
      path === "/Users/me/Movies/clip.mp4" ? { kind: "file", byteLength: 900 } : null,
    );
    expect(pickLocalFileLookupMatch(candidates, entries, 900)).toBe("/Users/me/Movies/clip.mp4");
    expect(pickLocalFileLookupMatch(candidates, entries, 901)).toBeNull();

    const twoCopies = candidates.map(() => ({ kind: "file", byteLength: 900 }));
    expect(pickLocalFileLookupMatch(candidates, twoCopies, 900)).toBeNull();
  });
});
