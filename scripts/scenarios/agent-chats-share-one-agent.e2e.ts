import { ProviderInstanceId } from "@t3tools/contracts";
import { expect } from "e2e";
import * as Effect from "effect/Effect";

import { T3_HOME } from "../e2e.config.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";

const seedAgent = Effect.fn("scenario.seedAgent")(function* (origin: string) {
  const client = yield* rpcClient(T3_HOME, origin);
  const { agent } = yield* client["agents.create"]({
    name: "Harbor",
    modelSelection: { instanceId: ProviderInstanceId.make("devReplay"), model: "multi-turn" },
  });
  yield* client["agents.saveItem"]({
    agentId: agent.id,
    title: "Pick the hotel",
    status: "needs_you",
    note: "North gate or south gate?",
  });
  return agent;
}, Effect.scoped);

test("An agent keeps separate chats beside its Home Chat", WEB, async ({ t3, app, screen }) => {
  await t3.project("demo");
  const agent = await runPromise(seedAgent(app.baseUrl ?? ""));
  await t3.open({ threadId: agent.threadId });
  await screen.getByRole("button", "New chat with Harbor").tap();
  await expect(screen.getByRole("textbox", "Message New thread")).toBeVisible();
  await screen.getByRole("textbox").fill("Compare the two trains");
  await screen.getByRole("textbox").press("Enter");
  await expect(screen.getByRole("button", "Stop generation")).toBeVisible();
  await app.screenshot("side-chat");

  await screen.getByRole("button", "Agent options for Harbor").tap();
  await app.screenshot("menu");
  await screen.getByRole("menuitem", "Items").tap();
  await expect(screen.getByText("North gate or south gate?")).toBeVisible();
  await app.screenshot("items");
  await screen.getByRole("button", "Mark done").tap();
  await expect(screen.getByRole("button", "Reopen")).toBeVisible();
  await app.screenshot("item-done");
  await screen.getByRole("button", "MEMORY.md", { exact: true }).tap();
  await expect(screen.getByText("Memory tidy-up")).toBeVisible();
  await app.screenshot("memory");
  await screen.getByRole("button", "Close").tap();

  await t3.open({ threadId: agent.threadId });
  await screen.getByRole("textbox").fill("Remember the harbor");
  await screen.getByRole("textbox").press("Enter");
  await expect(screen.getByRole("button", "Stop generation")).toBeVisible();
  await expect(screen.getByRole("button", "Stop generation")).toBeHidden();
  await screen.getByRole("button", "Agent options for Harbor").tap();
  await screen.getByRole("menuitem", "Start a fresh home chat").tap();
  // The chat it replaced stays, titled with its time.
  await expect(
    screen.getByRole("button", /^Harbor · \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/),
  ).toBeVisible();
  await expect(screen.getByRole("button", "Compare the two trains")).toBeVisible();
  // The fresh one starts without the old conversation.
  await expect(screen.getByRole("button", "SOUL.md", { exact: true })).toBeVisible();
  await app.screenshot("fresh-home");
});
