import type { AssistantCitation } from "@t3tools/contracts";

export function pinKey(pin: AssistantCitation) {
  return JSON.stringify([
    pin.environmentId,
    pin.threadId,
    pin.messageId,
    pin.start,
    pin.end,
    pin.text,
  ]);
}

export function updateThreadPins(
  pins: readonly AssistantCitation[] = [],
  pin: AssistantCitation,
  remove = false,
) {
  const key = pinKey(pin);
  if (remove) return pins.filter((item) => pinKey(item) !== key);
  return pins.some((item) => pinKey(item) === key) ? pins : [...pins, pin];
}
