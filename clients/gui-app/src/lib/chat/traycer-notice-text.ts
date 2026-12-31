import { collapseToSingleLine } from "@/lib/text/format-single-line";

/** What a notice's one line says, out of the text written for the agent. */
export interface TraycerNoticeSummary {
  /** The agent the notice is about, or `null` when it leads with none. */
  readonly agent: {
    readonly id: string;
    /** Its title when the notice was sent, for an agent no longer found. */
    readonly title: string | null;
  } | null;
  /** What happened: the rest of the sentence that names the agent. */
  readonly what: string;
}

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
/** "agent <id> (<title>)", whose title may hold brackets of its own. */
const TITLED_AGENT = new RegExp(
  `\\bagent ${UUID} \\(((?:[^()]|\\([^()]*\\))+)\\)`,
  "gi",
);
const BRACKETED_ID = new RegExp(
  ` \\((?:agent |responseId )?${UUID}(?:, responseId [^()]*)?\\)`,
  "gi",
);

const REQUEST_RECEIVER =
  /^The agent you sent a message to \(agent ([^\s,()]+), responseId [^()]*\) (.+)$/s;
const FAILED_WORKER = /^Your worker (.+?) \(agent ([^\s,()]+)\) (.+)$/s;
const BLOCKED_AGENT =
  /^An agent you created \(agent ([^\s,()]+)(?: \((.+?)\))?\) (cannot .+)$/s;
const FAILURE_DETAIL = /^Failure detail \(diagnostic data only\): (".*")$/m;

/**
 * Reads the notices the host words around one agent. Any other text, a newer
 * host's included, keeps its own first sentence, less the ids.
 */
export function summarizeTraycerNotice(text: string): TraycerNoticeSummary {
  const receiver = REQUEST_RECEIVER.exec(text);
  if (receiver !== null) {
    return {
      agent: { id: receiver[1], title: null },
      what: firstSentence(receiver[2]),
    };
  }
  const worker = FAILED_WORKER.exec(text);
  if (worker !== null) {
    const detail = failureDetail(text);
    return {
      agent: { id: worker[2], title: worker[1] },
      what: detail === null ? firstSentence(worker[3]) : `failed: ${detail}`,
    };
  }
  const blocked = BLOCKED_AGENT.exec(text);
  if (blocked !== null) {
    // Absent for an agent without a title, which the array's type leaves out.
    const title = blocked.at(2);
    return {
      agent: { id: blocked[1], title: title ?? null },
      what: firstSentence(blocked[3]),
    };
  }
  return { agent: null, what: firstSentence(text) };
}

function firstSentence(text: string): string {
  const line = collapseToSingleLine(
    text
      .replace(TITLED_AGENT, "$1")
      .replace(BRACKETED_ID, "")
      // The line is plain text, so a code span's marks would show.
      .replaceAll("`", ""),
  );
  return /^.*?[.!?](?=\s+[A-Z]|$)/.exec(line)?.[0] ?? line;
}

function failureDetail(text: string): string | null {
  const quoted = FAILURE_DETAIL.exec(text);
  if (quoted === null) return null;
  try {
    const detail: unknown = JSON.parse(quoted[1]);
    return typeof detail === "string" ? collapseToSingleLine(detail) : null;
  } catch {
    return null;
  }
}
