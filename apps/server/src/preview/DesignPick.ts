import {
  PreviewStreamDesignPick,
  PreviewStreamDesignPickInput,
  type PreviewAnnotationRect,
  type PreviewAnnotationScreenshot,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { CDPSession } from "playwright-core";

const isInput = Schema.is(PreviewStreamDesignPickInput);
const decodePick = Schema.decodeUnknownOption(
  Schema.Struct({
    ...PreviewStreamDesignPick.fields,
    screenshotSafe: Schema.Boolean,
  }),
);

// Run in the page world for React's development metadata. Only numbers and a boolean cross
// into the script. Never serialize outerHTML: it can include form state, scripts and signed URLs.
const PICK = String.raw`(x, y, detail) => {
  let el = document.elementFromPoint(x, y);
  while (el?.shadowRoot) {
    const inner = el.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === el) break;
    el = inner;
  }
  if (!el) return null;
  const { left, top, width, height, right, bottom } = el.getBoundingClientRect();
  const rect = { x: left, y: top, width, height };
  const tagName = el.localName;
  if (!detail) return { rect, tagName, element: null, screenshotSafe: false };

  const sensitive = 'input,textarea,select,[contenteditable],[role="textbox"],iframe,frame';
  // The crop can also include fields in a sibling shadow tree. Skip images rather
  // than scan an unbounded document when the clicked page is very large.
  let budget = 12000;
  const overlapsField = root => {
    const nodes = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
      if (!budget-- || (node.shadowRoot && overlapsField(node.shadowRoot))) return true;
      if (!node.matches(sensitive) && !(node.localName.includes("-") && !node.shadowRoot)) continue;
      const box = node.getBoundingClientRect();
      if (box.width && box.height && box.right > left && box.left < right &&
        box.bottom > top && box.top < bottom) return true;
    }
    return false;
  };
  const screenshotSafe = !el.closest(sensitive) && !overlapsField(document);

  const identifiers = node => {
    const safe = value => /^[a-zA-Z_][\w-]{0,62}$/.test(value);
    return { id: safe(node.id) ? node.id : "", classes: Array.from(node.classList).filter(safe).slice(0, 6) };
  };
  const { id, classes } = identifiers(el);
  const path = [];
  let target = el;
  for (let depth = 0; target && depth < 6; depth++) {
    const segment = [];
    for (let node = target; node && segment.length < 6; node = node.parentElement) {
      const names = identifiers(node);
      if (names.id) {
        segment.unshift("#" + names.id);
        break;
      }
      let part = CSS.escape(node.localName);
      if (names.classes.length) part += "." + names.classes[0];
      if (node.parentNode?.childElementCount > 1) {
        part += ":nth-child(" + (Array.prototype.indexOf.call(node.parentNode.children, node) + 1) + ")";
      }
      segment.unshift(part);
    }
    path.unshift(segment.join(" > "));
    target = target.getRootNode().host;
  }
  const attrs = (id ? ' id="' + id + '"' : '') + (classes.length ? ' class="' + classes.join(" ") + '"' : '');
  const htmlPreview = "<" + tagName + attrs + ">" +
    (el.hasChildNodes() ? "…</" + tagName + ">" : "");
  const style = getComputedStyle(el);
  const styles = [
    "display", "position", "width", "height", "padding", "margin", "gap", "align-items",
    "justify-content", "color", "background-color", "border", "border-radius", "box-shadow",
    "font-family", "font-size", "font-weight", "line-height", "letter-spacing", "text-align",
    "opacity", "transform"
  ].map(key => key + ": " + style.getPropertyValue(key).slice(0, 160) + ";").join("\n");
  const cleanPath = value => value.split(/[?#]/)[0].replace(/\/api\/assets\/[^/]+/gi, "/api/assets");
  let componentName = null;
  let source = null;
  try {
    const key = Object.keys(el).find(k => k.startsWith("__reactFiber$"));
    let fiber = key && el[key];
    for (let i = 0; fiber && i < 20; i++, fiber = fiber.return) {
      const name = fiber.type?.displayName || fiber.type?.name;
      if (!componentName && typeof name === "string") componentName = name.slice(0, 120);
      const debug = fiber._debugSource;
      if (!source && typeof debug?.fileName === "string") {
        const fileName = cleanPath(debug.fileName).split("/").slice(-4).join("/").slice(-512);
        source = { fileName, functionName: null, lineNumber: Number.isSafeInteger(debug.lineNumber) ? debug.lineNumber : null,
          columnNumber: Number.isSafeInteger(debug.columnNumber) ? debug.columnNumber : null };
      }
    }
  } catch { /* A framework's optional dev fields can be getters. */ }
  const pageUrl = /^https?:$/.test(location.protocol)
    ? location.origin
    : location.protocol;
  return { rect, tagName, screenshotSafe, element: {
    pageUrl: pageUrl.slice(0, 2048), pageTitle: cleanPath(document.title).slice(0, 512), tagName,
    selector: path.join(" >>> "), htmlPreview, styles, componentName, source, stack: [],
    pickedAt: new Date().toISOString()
  }};
}`;

async function inspect(session: CDPSession, message: PreviewStreamDesignPickInput) {
  const { requestId, x, y, detail } = message;
  const result = await session
    .send("Runtime.evaluate", {
      expression: `(${PICK})(${x}, ${y}, ${detail})`,
      returnByValue: true,
      timeout: 500,
      silent: true,
    })
    .catch(() => null);
  const value: unknown = result?.result.value;
  if (value && typeof value === "object") {
    const pick = decodePick({ ...value, requestId, screenshot: null });
    if (Option.isSome(pick)) return pick.value;
  }
  return {
    requestId,
    rect: null,
    tagName: "",
    element: null,
    screenshotSafe: false,
    screenshot: null,
  };
}

// The viewer can still show an old form after it has disappeared from the live DOM.
// Capture a fresh clip on the host and check the target on both sides of the capture.
export async function pickDesignElement(
  session: CDPSession,
  message: unknown,
  capture: (rect: PreviewAnnotationRect) => Promise<PreviewAnnotationScreenshot | null>,
): Promise<PreviewStreamDesignPick | null> {
  if (!isInput(message)) return null;
  const { screenshotSafe, ...pick } = await inspect(session, message);
  const { rect, element } = pick;
  if (
    !message.detail ||
    !screenshotSafe ||
    !rect ||
    !element ||
    !(rect.width > 0 && rect.height > 0) ||
    rect.width > 2048 ||
    rect.height > 2048 ||
    rect.width * rect.height > 2_000_000
  )
    return pick;
  const screenshot = await capture(rect).catch(() => null);
  if (!screenshot) return pick;
  const after = await inspect(session, message);
  if (
    !after.screenshotSafe ||
    !after.element ||
    !after.rect ||
    after.element.selector !== element.selector ||
    after.element.pageUrl !== element.pageUrl ||
    after.element.htmlPreview !== element.htmlPreview ||
    after.rect.x !== rect.x ||
    after.rect.y !== rect.y ||
    after.rect.width !== rect.width ||
    after.rect.height !== rect.height
  )
    return { ...pick, rect: null, element: null };
  return { ...pick, screenshot };
}
