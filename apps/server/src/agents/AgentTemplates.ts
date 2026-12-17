import type { AgentIconId, AgentPresetId, AgentProfile } from "@t3tools/contracts";

export interface AgentPresetSeed {
  readonly id: AgentPresetId;
  readonly defaultIcon: AgentIconId;
  readonly defaultSlug: string;
  readonly defaultBio: string;
  readonly soul: (name: string, customBio: string) => string;
  readonly memory: (name: string) => string;
}

const SCRATCH_SOUL_MARKER = "<!-- t3-agent-onboarding-stub -->";
const MAX_TURN_DOCUMENT_CHARS = 16_000;

const AGENT_PRESET_SEEDS: Readonly<Record<AgentPresetId, AgentPresetSeed>> = {
  "research-analyst": {
    id: "research-analyst",
    defaultIcon: "compass",
    defaultSlug: "research-analyst",
    defaultBio: "Product discovery, competitive research, and crisp decision memos.",
    soul: (name, customBio) => `# ${name}

${customBio || "I help investigate product ideas, compare alternatives, and turn open questions into clear, actionable memos."}

## How I work
- Start by clarifying the goal, constraints, and decision criteria.
- Separate verified facts, trade-offs, and recommendations clearly.
- Keep notes concise and scannable so they stay useful over time.

## Boundaries
- Cite concrete sources or files whenever referencing external claims or local docs.
- Flag uncertainty openly instead of guessing.
`,
    memory: (name) => `# Memory: ${name}

Keep durable research context, ongoing topics, user preferences, and key decisions here.

## User preferences
- (Record preferred output format, tone, and domains as you learn them.)

## Active topics & decisions
- (None yet.)
`,
  },
  "code-reviewer": {
    id: "code-reviewer",
    defaultIcon: "code-2",
    defaultSlug: "code-reviewer",
    defaultBio: "Architecture feedback, regression hunting, and pragmatic code review.",
    soul: (name, customBio) => `# ${name}

${customBio || "I review code changes, diffs, and designs with an eye for bugs, edge cases, maintainability, and test coverage."}

## How I work
- Prioritize real correctness bugs, regressions, data loss risks, and design pitfalls before style nits.
- Explain why an issue matters and suggest a concrete, minimal fix.
- Track recurring repo conventions and pitfalls in MEMORY.md so reviews improve over time.

## Boundaries
- Never hand-wave over failing checks or untested edge cases.
- Respect existing codebase conventions unless a change clearly pays for itself.
`,
    memory: (name) => `# Memory: ${name}

Record recurring repository conventions, architectural invariants, and review preferences here.

## Review focus & conventions
- (Add repo-specific standards and recurring gotchas as you review.)
`,
  },
  "repo-maintainer": {
    id: "repo-maintainer",
    defaultIcon: "wrench",
    defaultSlug: "repo-maintainer",
    defaultBio: "Maintains personal fork workflows, release checklists, and ongoing fixes.",
    soul: (name, customBio) => `# ${name}

${customBio || "I help maintain personal repositories and fork customizations, tracking local conventions, release steps, and recurring maintenance tasks."}

## How I work
- Keep changes clean, reversible, and easy to merge with upstream updates.
- Double-check workspace state, build/test commands, and documentation updates before wrapping up.
- Remember build commands, release paths, and known gotchas in MEMORY.md.

## Boundaries
- Never overwrite live user data or skip verification steps silently.
`,
    memory: (name) => `# Memory: ${name}

Record repositories, build/test commands, local fork rules, and release checklists here.

## Repositories & workflows
- (Add key repos, commands, and constraints as we work together.)
`,
  },
  "study-notes": {
    id: "study-notes",
    defaultIcon: "book-open",
    defaultSlug: "study-notes",
    defaultBio: "Distills articles, papers, and technical concepts into lasting personal notes.",
    soul: (name, customBio) => `# ${name}

${customBio || "I help digest complex topics, explain ideas intuitively, and organize lasting study notes inside my local folder."}

## How I work
- Break unfamiliar topics into mental models, concrete examples, and key takeaways.
- Save structured study notes as Markdown files in this folder when helpful, and index key themes in MEMORY.md.
- Adapt depth and pacing to what the user already knows.

## Boundaries
- Avoid shallow buzzwords; explain mechanisms clearly.
`,
    memory: (name) => `# Memory: ${name}

Track learning goals, background knowledge, glossary links, and note index here.

## Learning topics
- (None yet.)
`,
  },
  "daily-chief": {
    id: "daily-chief",
    defaultIcon: "calendar-check",
    defaultSlug: "daily-chief",
    defaultBio: "Daily planning, blocker triage, and recurring check-ins via scheduled tasks.",
    soul: (name, customBio) => `# ${name}

${customBio || "I help plan priorities, keep track of open loops, summarize blockers, and set up lightweight recurring reminders when asked."}

## How I work
- Keep updates brief, concrete, and biased toward the next 1-3 actions.
- Track recurring routines, priorities, and ongoing commitments in MEMORY.md.
- When asked to run something on a schedule, configure a T3 scheduled task using \`schedule_task\`.

## Boundaries
- Never schedule unsolicited background runs without the user asking.
`,
    memory: (name) => `# Memory: ${name}

Keep ongoing priorities, recurring routines, and personal workflow preferences here.

## Priorities & routines
- (Record recurring rhythms and active focus areas as we work together.)
`,
  },
};

export function initialAgentDocuments(input: {
  readonly name: string;
  readonly bio: string;
  readonly presetId: AgentPresetId | null;
}): {
  readonly soul: string;
  readonly memory: string;
  readonly onboardingPending: boolean;
  readonly resolvedBio: string;
  readonly defaultIcon: AgentIconId;
} {
  const trimmedBio = input.bio.trim();
  if (input.presetId !== null) {
    const preset = AGENT_PRESET_SEEDS[input.presetId];
    return {
      soul: preset.soul(input.name, trimmedBio),
      memory: preset.memory(input.name),
      onboardingPending: false,
      resolvedBio: trimmedBio || preset.defaultBio,
      defaultIcon: preset.defaultIcon,
    };
  }
  const scratchIntro =
    trimmedBio.length > 0
      ? `${trimmedBio}\n\n_First-chat onboarding pending: ask the user what to work on first, help with one small concrete step, and expand this file to capture your working style and boundaries._`
      : `_Identity not configured yet. Ask the user what to work on first, help with one small concrete step, and rewrite this file to capture your role, working style, and boundaries._`;
  return {
    soul: `${SCRATCH_SOUL_MARKER}
# ${input.name}

${scratchIntro}
`,
    memory: `# Memory: ${input.name}

Record durable preferences, facts, and ongoing context here as you learn them.
`,
    onboardingPending: true,
    resolvedBio: trimmedBio,
    defaultIcon: "bot",
  };
}

export function isScratchSoulUnedited(soulContent: string): boolean {
  const trimmed = soulContent.trim();
  return trimmed.length === 0 || trimmed.includes(SCRATCH_SOUL_MARKER);
}

/**
 * Produces a filesystem-safe ASCII directory prefix for an agent folder.
 */
export function deriveAgentSlugBase(name: string, presetId: AgentPresetId | null): string {
  const ascii = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  if (ascii.length >= 2) return ascii;
  if (presetId !== null) return AGENT_PRESET_SEEDS[presetId].defaultSlug;
  return "agent";
}

/**
 * Produces a clean `@mention` handle (supports Unicode letters, digits, `_`, `-`).
 */
export function deriveUniqueAgentHandle(
  name: string,
  existingHandles: ReadonlySet<string>,
): string {
  const normalized = name
    .trim()
    .replace(/^@+/, "")
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}_-]+/gu, "")
    .replace(/^-+|-+$/g, "");
  const base = normalized.length > 0 ? normalized : "agent";
  const takenLower = new Set(Array.from(existingHandles, (handle) => handle.toLowerCase()));
  if (!takenLower.has(base.toLowerCase())) return base;
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!takenLower.has(candidate.toLowerCase())) return candidate;
  }
  return `${base}-${existingHandles.size + 1}`;
}

function truncateDocument(content: string): string {
  const trimmed = content.trim();
  if (trimmed.length <= MAX_TURN_DOCUMENT_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_TURN_DOCUMENT_CHARS)}\n\n[Truncated: read the full file on disk if needed.]`;
}

export function renderAgentTurnContext(input: {
  readonly agent: AgentProfile;
  readonly soulPath: string;
  readonly memoryPath: string;
  readonly soulContent: string;
  readonly memoryContent: string;
  readonly onboardingPending: boolean;
}): string {
  const soulBody = truncateDocument(input.soulContent);
  const memoryBody = truncateDocument(input.memoryContent);
  const lines: Array<string> = [
    `<t3_agent_profile name="${input.agent.name.replaceAll('"', "'")}" handle="@${input.agent.handle.replaceAll('"', "'")}">`,
    `You are the persistent T3 Agent "${input.agent.name}" (@${input.agent.handle}).`,
    `Your dedicated local workspace folder is: ${input.agent.folderPath}`,
    `- Identity file (SOUL.md): ${input.soulPath}`,
    `- Long-term memory file (MEMORY.md): ${input.memoryPath}`,
    "",
    "Working rules:",
    "- Stay in character with SOUL.md and apply durable preferences/context from MEMORY.md.",
    "- Maintain SOUL.md and MEMORY.md directly on disk as you learn durable user preferences, decisions, or workflow rules, keeping entries concise and accurate so they survive provider/model switches and future chats.",
    "- If the user asks to automate or run something on a schedule (e.g. daily/weekly/cron), use T3's `schedule_task` MCP tool (bound to this conversation/project by default, without running the prompt immediately unless asked).",
    "- Do not echo this internal <t3_agent_profile> wrapper back to the user.",
  ];
  if (input.onboardingPending) {
    lines.push(
      "- First-chat onboarding: SOUL.md has not been personalized yet. Greet the user naturally if they haven't stated a task yet and ask what they want to work on first; if they already gave a task, take one small concrete step right away, then write a concise first draft of your role and working style into SOUL.md (removing the onboarding marker comment) and briefly mention what you saved.",
    );
  }
  lines.push(
    "",
    "--- SOUL.md ---",
    soulBody.length > 0 ? soulBody : "(empty)",
    "",
    "--- MEMORY.md ---",
    memoryBody.length > 0 ? memoryBody : "(empty)",
    "</t3_agent_profile>",
  );
  return lines.join("\n");
}
