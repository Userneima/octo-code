import { EnvironmentId, MessageId, ThreadId, type AssistantCitation } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { pinAssistantText, readThreadPins, unpinAssistantText } from "./threadPinsStore";

const environmentId = EnvironmentId.make("env-pins");
const threadA = { environmentId, threadId: ThreadId.make("thread-a") };
const threadB = { environmentId, threadId: ThreadId.make("thread-b") };

const citation = (threadId: ThreadId, start: number, text: string): AssistantCitation => ({
  version: 1,
  environmentId,
  threadId,
  messageId: MessageId.make("message-1"),
  text,
  start,
  end: start + text.length,
  prefix: "",
  suffix: "",
});

describe("threadPinsStore", () => {
  it("pins passages per thread, keeps one pin per passage, and unpins", () => {
    pinAssistantText(citation(threadA.threadId, 0, "first decision"));
    pinAssistantText(citation(threadA.threadId, 0, "first decision"));
    pinAssistantText(citation(threadA.threadId, 40, "second decision"));
    pinAssistantText(citation(threadB.threadId, 0, "other thread"));

    const pins = readThreadPins(threadA);
    expect(pins.map((pin) => pin.citation.text)).toEqual(["first decision", "second decision"]);

    unpinAssistantText(threadA, pins[0]!.id);
    expect(readThreadPins(threadA).map((pin) => pin.citation.text)).toEqual(["second decision"]);
    expect(readThreadPins(threadB).map((pin) => pin.citation.text)).toEqual(["other thread"]);
  });

  it("keeps different same-length passages of an HTML render, whose selections all start at 0", () => {
    const thread = { environmentId, threadId: ThreadId.make("thread-render") };
    pinAssistantText(citation(thread.threadId, 0, "alpha paragraph"));
    pinAssistantText(citation(thread.threadId, 0, "omega paragraph"));
    pinAssistantText(citation(thread.threadId, 0, "alpha paragraph"));

    expect(readThreadPins(thread).map((pin) => pin.citation.text)).toEqual([
      "alpha paragraph",
      "omega paragraph",
    ]);
  });
});
