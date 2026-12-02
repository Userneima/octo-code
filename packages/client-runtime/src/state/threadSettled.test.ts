import { describe, expect, it } from "vite-plus/test";

import { resolveThreadSwipeActions } from "./threadSettled.ts";

const supported = {
  variant: "card" as const,
  settlementSupported: true,
  snoozeSupported: true,
  snoozable: true,
};

describe("resolveThreadSwipeActions", () => {
  it.each([
    { name: "card", input: supported, expected: { primary: "settle", secondary: "snooze" } },
    {
      name: "slim",
      input: { ...supported, variant: "slim" as const },
      expected: { primary: "unsettle", secondary: "snooze" },
    },
    {
      name: "no settlement support archives instead",
      input: { ...supported, settlementSupported: false },
      expected: { primary: "archive", secondary: "snooze" },
    },
    {
      name: "snoozed wakes, whatever the shelf",
      input: { ...supported, variant: "slim" as const, snoozed: true },
      expected: { primary: "unsnooze", secondary: null },
    },
    {
      name: "not snoozable offers no secondary",
      input: { ...supported, snoozable: false },
      expected: { primary: "settle", secondary: null },
    },
    {
      name: "no snooze support offers no secondary",
      input: { ...supported, snoozeSupported: false },
      expected: { primary: "settle", secondary: null },
    },
  ])("$name", ({ input, expected }) => {
    expect(resolveThreadSwipeActions(input)).toEqual(expected);
  });
});
