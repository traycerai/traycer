/**
 * Single source of the empty-title display fallback for every titled node the
 * GUI renders (epics, phases, chats, terminals, and artifact kinds).
 *
 * A node created from the landing composer (or any not-yet-titled record) is
 * stored with an empty title (`""`) - the structural "no title yet" state -
 * and the title is later generated from the first prompt. Until then (and
 * forever, for a never-prompted node) every surface that renders a title must
 * fall back to something meaningful so no tab / list row / breadcrumb / mention
 * ever shows a blank label.
 *
 * Two fallback tiers:
 *
 * 1. **Plain kind-label fallback** - `displayTitle(title, kind)` returns the
 *    raw title when non-empty, else the per-kind `"Untitled <kind>"` literal.
 *    Use it at surfaces that only carry the raw title + kind.
 *
 * 2. **Source-aware fallback** - `epicDisplayTitle` / `chatDisplayTitle` derive
 *    a richer value from a record-specific source (the epic's
 *    `initialUserPrompt`, the chat's first user message) before falling back to
 *    the kind-label. Use them at surfaces that carry that source so an empty
 *    stored title still renders a meaningful label.
 *
 * RENDER-ONLY: apply these helpers where the string is rendered. Data, action,
 * and store fields must carry the RAW title. The exception is the small set of
 * surfaces that bake the fallback into data (e.g. phase list items, the epic
 * tab name) - those still source the literal from `UNTITLED_LABELS` here so the
 * strings stay single-sourced.
 */
import type { EpicNodeKind } from "@/lib/artifacts/node-display";
import { createEpicName } from "@/lib/epic-name";

/**
 * Kinds that carry a display title. Superset of `EpicNodeKind` with the two
 * top-level task kinds (`epic`, `phase`) that live outside the node tree, plus
 * the interface-agnostic `agent` kind and the `bot` and `thread` a task's bot
 * surfaces name - all share the same empty-title fallback contract.
 */
export type DisplayTitleKind =
  | EpicNodeKind
  | "epic"
  | "phase"
  | "agent"
  | "bot"
  | "thread";

/**
 * Per-kind "Untitled <kind>" labels, and a bot's "New bot" and a thread's
 * "New thread". A bot's worker (`agent`) is an "Untitled worker"; a chat of no
 * settled kind (`chat`) keeps "Untitled agent".
 * A non-empty stored title is displayed as supplied.
 */
const UNTITLED_LABELS: Readonly<Record<DisplayTitleKind, string>> = {
  epic: "Untitled task",
  phase: "Untitled phase",
  agent: "Untitled worker",
  // A bot is made at the click and its first message names it, so until then
  // it is new rather than untitled.
  bot: "New bot",
  // As a bot: made at the click, named by its first message.
  thread: "New thread",
  chat: "Untitled agent",
  terminal: "Untitled terminal",
  spec: "Untitled spec",
  ticket: "Untitled ticket",
  story: "Untitled story",
  review: "Untitled review",
  html: "Untitled page",
  canvas: "Untitled canvas",
  file: "Untitled file",
};

/**
 * What a sentence calls one chat by its kind: "bot", "thread" or, for a bot's
 * worker (kind `agent`), "worker". A chat whose kind is not settled (`chat`)
 * keeps "agent", the word every other chat surface uses. Lower case, for the
 * middle of a sentence ("this bot").
 */
export function chatNoun(kind: "bot" | "thread" | "agent" | "chat"): string {
  switch (kind) {
    case "agent":
      return "worker";
    case "chat":
      return "agent";
    case "bot":
    case "thread":
      return kind;
  }
}

/** User-facing literal for an empty epic title. Single-sourced from the map. */
export const UNTITLED_EPIC_TITLE = UNTITLED_LABELS.epic;

/**
 * The host's own empty-title placeholder. The host synthesizes it into the
 * workspace-context light for an epic that has no title yet, and a since
 * reverted poll wrote it into tab records on some builds.
 */
const HOST_UNTITLED_EPIC_PLACEHOLDER = "Untitled";

/**
 * Whether an epic title is a REAL name - one a user or the title generator
 * chose - rather than the absence of one.
 *
 * Three spellings of absence reach a tab record or a session's title today,
 * and each reads as a name to a plain non-empty check:
 *
 *  - empty after trim;
 *  - `UNTITLED_EPIC_TITLE`, the GUI fallback the create paths bake into a tab
 *    record when the caller had no title;
 *  - the host placeholder above.
 *
 * ONE predicate, because it answers one question in two places that must
 * agree: whether a hidden tab still has metadata worth holding a session for,
 * and whether the title that session just observed ends that hold. Two
 * predicates would let a host-synthesized "Untitled" end a hold the tab's own
 * record says is still needed.
 */
export function isRealEpicTitle(title: string | null | undefined): boolean {
  if (title === null || title === undefined) return false;
  const trimmed = title.trim();
  if (trimmed.length === 0) return false;
  if (trimmed === UNTITLED_EPIC_TITLE) return false;
  return trimmed !== HOST_UNTITLED_EPIC_PLACEHOLDER;
}

/** The "Untitled <kind>" fallback label for a given kind. */
function untitledLabel(kind: DisplayTitleKind): string {
  return UNTITLED_LABELS[kind];
}

/**
 * The title to render for a node: the raw title when non-empty, else the
 * per-kind "Untitled <kind>" fallback. Use at surfaces that only have the raw
 * title + kind; prefer the source-aware helpers below where the record's
 * derivation source is available.
 */
export function displayTitle(title: string, kind: DisplayTitleKind): string {
  return title.length > 0 ? title : untitledLabel(kind);
}

/**
 * Source-aware epic title: the raw title when non-empty, else a slice of the
 * epic's `initialUserPrompt` (via `createEpicName`) when that yields a
 * non-empty result, else "Untitled task".
 */
export function epicDisplayTitle(epic: {
  readonly title: string;
  readonly initialUserPrompt: string;
}): string {
  if (epic.title.length > 0) return epic.title;
  const derived = createEpicName(epic.initialUserPrompt);
  return derived.length > 0 ? derived : untitledLabel("epic");
}

/**
 * Source-aware chat title: the raw title when non-empty, else a slice of the
 * first user message when one is available, else "Untitled agent".
 *
 * `firstUserMessage` is `null` at the light render surfaces (sidebar tree, tab
 * strip) that do not carry chat messages. Those surfaces fall back to
 * "Untitled agent"; surfaces that have messages pass the derived slice.
 */
export function chatDisplayTitle(chat: {
  readonly title: string;
  readonly firstUserMessage: string | null;
}): string {
  if (chat.title.length > 0) return chat.title;
  if (chat.firstUserMessage !== null && chat.firstUserMessage.length > 0) {
    return chat.firstUserMessage;
  }
  return untitledLabel("chat");
}

/** Whether a chat tab's saved name is an untitled fallback rather than a title. */
export function isUntitledChatName(name: string): boolean {
  return (
    name === displayTitle("", "agent") ||
    name === displayTitle("", "chat") ||
    name === displayTitle("", "bot") ||
    name === displayTitle("", "thread") ||
    // The fallback older clients saved.
    name === "Untitled chat" ||
    // The name the drafts list opens an untitled chat under.
    name === "Agent"
  );
}
