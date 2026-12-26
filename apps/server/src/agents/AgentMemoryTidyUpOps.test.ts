import { expect, it } from "@effect/vitest";

import { removeMovedLines, restoreMovedLines, tidyUpPrompt } from "./AgentMemoryTidyUpOps.ts";

it("puts a line from below a code block back outside it", () => {
  const fact = "- 2026-01-01 Old fact";
  const memory = ["# Memory", "", "```", "# Memory", "```", fact, ""].join("\n");
  const { memory: without, moved } = removeMovedLines(memory, [
    { raw: fact, note: "archive", keptLine: null },
  ]);
  expect(without).not.toContain(fact);
  const { memory: restored } = restoreMovedLines(without, moved);
  expect(restored).toContain(fact);
  expect(restored.split("```")[1]).toBe("\n# Memory\n");
});

it("keeps lines that look like secrets out of the prompt", () => {
  const prompt = tidyUpPrompt({
    memory: [
      "- 2026-01-01 API key: hunter-memory",
      "- 2026-01-02 PR 12 is open",
      "- 2026-01-02 password is",
      "",
      "- 2026-01-02 hunter-value",
      `-----BEGIN ${"PRIVATE KEY"}-----`,
      "hunter-body",
      "-----END PRIVATE KEY-----",
      "- 2026-01-03 The build needs Node 22",
    ].join("\n"),
    notes: [
      {
        name: "staging",
        text: "**密码**：hunter-bold\n密码是：\nhunter-topic\nAPI key:\n```txt\nhunter-fence\n```\nHost is up",
      },
      { name: "archive", text: "- 2025-12-01 token = hunter-archive" },
    ],
    chats: [
      {
        title: "密码是 hunter-title",
        lines: [
          {
            byOwner: true,
            text: `Go on\n密码是 hunter-chat\n-----BEGIN ${"PRIVATE KEY"}-----\nhunter-key\n-----END PRIVATE KEY-----`,
          },
          { byOwner: false, text: "`token` is:" },
          { byOwner: true, text: "hunter-reply" },
          { byOwner: true, text: "Thanks" },
        ],
      },
    ],
  });
  expect(prompt).not.toContain("hunter");
  expect(prompt).toContain("PR 12 is open");
  expect(prompt).toContain("The build needs Node 22");
  expect(prompt).toContain("Host is up");
  expect(prompt).toContain("Owner: Go on");
  expect(prompt).toContain("Owner: Thanks");
});
