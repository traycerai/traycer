import { FIND_BLOCK_ATTR } from "@/lib/find-engine/find-blocks";
import { SPOKEN_BLOCK_TAGS } from "./spoken-block-tags";

/**
 * Marks the root of a reply's rendered text (a `TextSegment`), the only part
 * of a turn read aloud: tool cards, reasoning and notices are not the reply.
 */
export const SPOKEN_TEXT_ATTR = "data-spoken-text";

/** Marks a control whose label is prose the reader reads (a next-step option). */
export const SPOKEN_CONTROL_ATTR = "data-spoken-control";

/** Never read: code, diagrams and media, and the find mirrors beside them. */
const SKIPPED_SELECTOR = [
  "pre",
  "img",
  "svg",
  "video",
  "audio",
  "iframe",
  "script",
  "style",
  "template",
  "[inert]",
  "[hidden]",
  '[aria-hidden="true"]',
  "[data-quote-code-block]",
  `[${FIND_BLOCK_ATTR}]`,
].join(",");

const CONTROL_SELECTOR =
  'button, input, select, textarea, [role="button"], [role="menuitem"]';

/** Controls that show prose: agent, task, thread and artifact chips, next-step options. */
const READ_CONTROL_SELECTOR = [
  "[data-agent-reference]",
  "[data-task-reference]",
  "[data-thread-reference]",
  "[data-traycer-ref]",
  `[${SPOKEN_CONTROL_ATTR}]`,
].join(",");

const BLOCK_SELECTOR = SPOKEN_BLOCK_TAGS.join(",");

type HeldThreadChipReadability = (
  token: string,
  threadId: string,
  botLifetime: string | null,
) => boolean;

/**
 * A reply's paragraphs as the reader sees them, read from the reply's own
 * rendered DOM when Play is pressed. Speech is the display by construction:
 * chips read their label, next steps their prose and option labels, raw
 * HTML whatever the sanitized render kept on screen, and a closed `<details>`
 * only its summary.
 *
 * `turn` is the row's `[data-assistant-turn]` element; a subagent card's
 * conversation inside it renders through the same text segment, and is not
 * this reply.
 */
export function spokenParagraphsFromRenderedReply(
  turn: Element,
  isHeldThreadReadable: HeldThreadChipReadability,
): string[] {
  const reader = new ParagraphReader(isHeldThreadReadable);
  for (const root of turn.querySelectorAll(`[${SPOKEN_TEXT_ATTR}]`)) {
    if (root.closest("[data-subagent-conversation]") !== null) continue;
    reader.flush();
    reader.read(root);
    reader.flush();
  }
  return reader.paragraphs;
}

class ParagraphReader {
  readonly paragraphs: string[] = [];
  private current = "";
  private readonly isHeldThreadReadable: HeldThreadChipReadability;

  constructor(isHeldThreadReadable: HeldThreadChipReadability) {
    this.isHeldThreadReadable = isHeldThreadReadable;
  }

  flush(): void {
    const paragraph = this.current.replace(/\s+/g, " ").trim();
    if (paragraph.length > 0) this.paragraphs.push(paragraph);
    this.current = "";
  }

  read(node: Node): void {
    for (const child of shownChildren(node)) {
      if (child.nodeType === Node.TEXT_NODE) {
        this.current += child.textContent ?? "";
        continue;
      }
      if (!(child instanceof Element) || !shown(child)) continue;
      if (child.tagName === "BR") {
        this.current += " ";
        continue;
      }
      if (child.matches("[data-thread-reference]")) {
        const token = child.getAttribute("data-thread-token") ?? "";
        const threadId = child.getAttribute("data-thread-reference") ?? "";
        const botLifetime = child.getAttribute("data-bot-lifetime");
        if (this.isHeldThreadReadable(token, threadId, botLifetime)) {
          this.readSpaced(child);
        } else {
          this.current += token;
        }
        continue;
      }
      const block = child.matches(BLOCK_SELECTOR);
      if (block) this.flush();
      this.read(child);
      if (block) this.flush();
    }
  }

  private readSpaced(element: Element): void {
    const parts: string[] = [];
    for (const child of shownChildren(element)) {
      const partReader = new ParagraphReader(this.isHeldThreadReadable);
      if (child.nodeType === Node.TEXT_NODE) {
        partReader.current += child.textContent ?? "";
      } else if (child instanceof Element && shown(child)) {
        partReader.read(child);
      }
      partReader.flush();
      if (partReader.paragraphs.length > 0) {
        parts.push(partReader.paragraphs.join(" "));
      }
    }
    if (parts.length > 0) {
      this.current += parts.join(" ");
    }
  }
}

/**
 * The children the reader sees. A closed `<details>` shows only its summary
 * whatever its CSS says, so computed style cannot tell; its `open` attribute
 * follows the reader's toggle.
 */
function shownChildren(node: Node): ReadonlyArray<Node> {
  if (
    node instanceof Element &&
    node.tagName === "DETAILS" &&
    !node.hasAttribute("open")
  ) {
    const summary = Array.from(node.children).find(
      (child) => child.tagName === "SUMMARY",
    );
    return summary === undefined ? [] : [summary];
  }
  return Array.from(node.childNodes);
}

function shown(element: Element): boolean {
  if (element.matches(SKIPPED_SELECTOR)) return false;
  if (
    element.matches(CONTROL_SELECTOR) &&
    !element.matches(READ_CONTROL_SELECTOR)
  ) {
    return false;
  }
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  return style?.display !== "none" && style?.visibility !== "hidden";
}
