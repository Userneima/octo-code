// MEMORY.md read as one fact per line. The line model, the protected lines and the 200-line load
// follow Orca's bot memory (github.com/stablyai/orca, MIT, Copyright (c) 2026 Lovecast Inc.).

/** Lines of MEMORY.md a chat loads; the rest stays on disk for the agent to read. */
const AGENT_MEMORY_LINE_CAP = 200;
/** Long lines could still flood a turn, so the loaded text is bounded too. */
const LOADED_MEMORY_MAX_CHARS = 32_000;

const FENCE = /^\s*(?:```|~~~)/;
const LIST_LINE = /^\s*[-*]\s+(.*)$/;
// Headings, table rows, HTML comments and rules.
const NOT_A_FACT = /^(?:#{1,6}(?:\s|$)|\||<!--|[\s*_=:-]+$)/;
const DATED_TEXT = /^\[?(\d{4}-\d{2}-\d{2})\]?(?:\s*[:\uFF1A\u2013\u2014-]\s*|\s+)(.*)$/;

export const isMemoryFence = (line: string): boolean => FENCE.test(line);

/** Which lines are inside a code fence, its own two lines included. */
export function fencedMemoryLines(lines: ReadonlyArray<string>): ReadonlyArray<boolean> {
  let open = false;
  return lines.map((line) => {
    if (!isMemoryFence(line)) return open;
    open = !open;
    return true;
  });
}

export interface AgentMemoryFact {
  /** Index into the file's lines. */
  readonly line: number;
  readonly raw: string;
  /** `YYYY-MM-DD` when the line starts with one. */
  readonly date: string | null;
  readonly text: string;
  /** Its words without bullet, date and spacing: two lines with one key state one fact. */
  readonly key: string;
}

export function parseMemoryFacts(memory: string): ReadonlyArray<AgentMemoryFact> {
  const facts: Array<AgentMemoryFact> = [];
  const lines = memory.split(/\r?\n/);
  const fenced = fencedMemoryLines(lines);
  lines.forEach((raw, line) => {
    const plain = raw.trim();
    if (fenced[line] || plain === "" || NOT_A_FACT.test(plain)) return;
    const body = (LIST_LINE.exec(raw)?.[1] ?? plain).trim();
    if (body === "") return;
    const dated = DATED_TEXT.exec(body);
    const text = (dated?.[2] ?? body).trim();
    facts.push({ line, raw, date: dated?.[1] ?? null, text, key: text.replace(/\s+/g, " ") });
  });
  return facts;
}

/** What a chat loads of MEMORY.md, and how many lines it leaves on disk. */
export function loadedMemory(memory: string): { readonly text: string; readonly omitted: number } {
  const lines = memory.trim().split(/\r?\n/);
  const loaded: Array<string> = [];
  let chars = 0;
  for (const line of lines.slice(0, AGENT_MEMORY_LINE_CAP)) {
    chars += line.length + 1;
    if (chars > LOADED_MEMORY_MAX_CHARS) break;
    loaded.push(line);
  }
  return { text: loaded.join("\n"), omitted: lines.length - loaded.length };
}

/** The fact lines `after` has and `before` lacks; null when anything but a fact line differs. */
export function addedMemoryFacts(before: string, after: string): ReadonlyArray<string> | null {
  const [was, now] = [parseMemoryFacts(before), parseMemoryFacts(after)];
  const others = (text: string, facts: ReadonlyArray<AgentMemoryFact>) => {
    const factLines = new Set(facts.map((fact) => fact.line));
    return text
      .split(/\r?\n/)
      .filter((raw, line) => raw.trim() !== "" && !factLines.has(line))
      .map((raw) => raw.trim())
      .join("\n");
  };
  return others(before, was) === others(after, now) ? factsMissingFrom(was, now) : null;
}

export const removedMemoryFacts = (before: string, after: string): ReadonlyArray<string> =>
  factsMissingFrom(parseMemoryFacts(after), parseMemoryFacts(before));

function factsMissingFrom(
  from: ReadonlyArray<AgentMemoryFact>,
  facts: ReadonlyArray<AgentMemoryFact>,
): ReadonlyArray<string> {
  // A new date is news too: "seen on 05-01" and "seen on 05-09" are not one line.
  const dated = (fact: AgentMemoryFact) => `${fact.date ?? ""} ${fact.key}`;
  const known = new Set(from.map(dated));
  return facts.filter((fact) => !known.has(dated(fact))).map((fact) => fact.raw.trim());
}

// Leading words that type a line as the owner's own.
const OWNER_KIND =
  /^(?:rule|prefers|preference|decided|decision|规则|偏好|决定)\s*[:\uFF1A(\uFF08]/i;
const STANDING_WORDS =
  /\b(?:always|never|from now on|going forward|don['\u2019]?t|do not|stop|must|only|instead of|owner (?:said|says|wants|prefers|decided))\b/i;
// The same standing words as a Chinese speaker writes them.
const STANDING_WORDS_ZH =
  /必须|务必|不要|不得|不许|不准|不可|禁止|别再|永远|始终|总是|一律|只能|只用|以后|今后|每次都|绝不|(?:他|她|用户|主人)(?:要求|希望|想要)|偏好|喜欢|他定|已定|决定|拍板|授权|点头/;

/** A line only the owner may change: a rule, preference or decision, or one that reads like one. */
export const isProtectedMemoryLine = (text: string): boolean =>
  OWNER_KIND.test(text) || STANDING_WORDS.test(text) || STANDING_WORDS_ZH.test(text);
