import type { LandingDraftRetirementMirror } from "@/lib/persist/landing-sends-port";
import { landingDraftPresentation } from "./landing-draft-retirement";
import {
  chatDraftAddressFromKey,
  chatDraftKey,
} from "@/lib/drafts/chat-draft-address";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { PoolDraft } from "./pool-drafts";

import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { LANDING_DRAFT_TITLE_FALLBACK } from "@/lib/composer/landing-draft-title";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import type { DraftDeleteSelection } from "./checked-draft-delete";
import {
  listedDeleteWitness,
  newChatBoundHostId,
} from "@/lib/drafts/draft-mirror-coordinator";
import type { DraftState } from "@/stores/composer/composer-draft-store";
import type { NewConversationModalDraftPatch } from "@/stores/epics/new-conversation-modal-store";
import {
  landingDraftOpenHere,
  landingDraftShownNow,
  landingRowIsForeign,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { isLeftDraftCopy } from "./covered-drafts";

/**
 * A row's text is clamped to a few wrapped lines; past this many characters
 * nothing is ever drawn, so a pasted essay does not put its whole body in the
 * DOM.
 */
const PREVIEW_LIMIT = 400;

/** A row published by a host before any local composer named its chat/epic. */
const CHAT_TITLE_FALLBACK = "Agent";
const EPIC_TITLE_FALLBACK = "Task";
/** Title fallback for a textless (image-only) new-bot draft. */
const NEW_CHAT_TITLE_FALLBACK = "New bot";

interface DraftInventoryRowFields {
  /** Landing draft id, or the host row's `draftId` for the other kinds. */
  readonly id: string;
  /**
   * The draft's typed text flattened onto one run, or the per-kind fallback
   * for a textless (image-only) draft.
   */
  readonly preview: string;
  /** The document itself - Copy flattens it, Undo restores it. */
  readonly content: JsonContent;
  readonly lastTouchedAt: number;
  /** The draft's surface is open in this window (`Open` badge). */
  readonly open: boolean;
  /** A replica has no local Undo snapshot. */
  readonly foreign: boolean;
  readonly poolDraft?: PoolDraft;
  readonly poolScopeId?: string | null;
}

interface ChatDraftRowFields extends DraftInventoryRowFields {
  readonly epicId: string;
  readonly epicTitle: string;
  readonly ownerHostId: string;
}

export type DraftInventoryRow =
  | (DraftInventoryRowFields & {
      readonly kind: "landing";
      /** `null` while the draft is unadopted - nothing to route through. */
      readonly ownerHostId: string | null;
    })
  | (ChatDraftRowFields & {
      readonly kind: "chat";
      readonly deleteWitness?: DraftDeleteSelection | null;
      readonly chatId: string;
      readonly chatTitle: string;
    })
  | (Omit<ChatDraftRowFields, "ownerHostId"> & {
      readonly kind: "new-chat";
      /** `null` while no computer has it, only its cloud copy. */
      readonly ownerHostId: string | null;
    });

/**
 * Which composer is asking. The scope's OWN draft is the live buffer being
 * edited, so it is never a row under either filter.
 */
export interface DraftInventoryScope {
  readonly surface: "landing";
  readonly activeDraftId: string | null;
}

export type DraftInventoryFilter = "current" | "all";

export interface DraftInventoryInput {
  readonly scope: DraftInventoryScope;
  readonly filter: DraftInventoryFilter;
  readonly landingRetirementView?: LandingDraftRetirementMirror;
  readonly landing: ReadonlyArray<LandingDraftTab>;
  /** Keyed by `chatDraftKey`, as the composer draft store keeps them. */
  readonly composer: Partial<Record<string, DraftState>>;
  readonly newChat: Readonly<
    Record<string, NewConversationModalDraftPatch | undefined>
  >;
  /** `chatDraftKey`s of the chats open as a tile anywhere in this window. */
  readonly openChatDraftKeys: ReadonlySet<string>;
  /** Only a live mirror can speak for its computer's local buffers. */
  readonly liveSessionHostIds: ReadonlySet<string>;
  readonly poolDrafts?: ReadonlyArray<DraftDocument>;
  readonly poolServes?: boolean;
  readonly poolScopeId?: string | null;
  /** The drafts of this browser that have a cloud copy. */
  readonly cloudCopyDraftIds?: ReadonlySet<string>;
}

/**
 * The drafts list, newest first. Pure apart from two module-level reads the
 * stores themselves already depend on - the landing placement host
 * (`landingRowIsForeign`) and the epic's bound mirror host
 * (`newChatBoundHostId`).
 */
export function listDraftInventory(
  input: DraftInventoryInput,
): ReadonlyArray<DraftInventoryRow> {
  const rows = [...landingRows(input)];
  if (input.filter === "all") {
    rows.push(...chatRows(input), ...newChatRows(input));
  }
  if (input.poolDrafts !== undefined) {
    const listed = new Map(rows.map((row, index) => [row.id, index]));
    const tabs = new Map(input.landing.map((tab) => [tab.id, tab]));
    for (const draft of input.poolDrafts) {
      // A serving computer can open and send even a foreign landing tab.
      if (draft.kind === "landing" && !input.poolServes) continue;
      if (input.liveSessionHostIds.has(draft.ownerHostId)) continue;
      if (isLeftDraftCopy(draft)) continue;
      const index = listed.get(draft.draftId);
      // In the picker the pool only supplies the route for an existing
      // landing mirror. It never adds another row.
      if (input.filter === "current" && index === undefined) continue;
      const tab = tabs.get(draft.draftId);
      if (
        index !== undefined &&
        (draft.kind !== "landing" || tab === undefined)
      )
        continue;
      const row =
        draft.kind === "landing"
          ? poolLandingRow(input, draft, tab)
          : poolChatRow(input, draft);
      if (row === null) continue;
      if (index === undefined) {
        listed.set(row.id, rows.length);
        rows.push(row);
      } else {
        rows[index] = row;
      }
    }
  }
  // Flat, newest first, ties broken by id so the order is total.
  return rows.sort(
    (left, right) =>
      right.lastTouchedAt - left.lastTouchedAt ||
      left.id.localeCompare(right.id),
  );
}

function poolLandingRow(
  input: DraftInventoryInput,
  draft: Extract<DraftDocument, { kind: "landing" }>,
  tab: LandingDraftTab | undefined,
): DraftInventoryRow | null {
  // Ingest may already have installed this published row. Preserve the
  // local view and never replace pending edits or another owner's tab.
  if (
    draft.draftId === input.scope.activeDraftId ||
    landingDraftPresentation(draft.draftId, input.landingRetirementView) !==
      "allowed" ||
    isEmptyLandingDraftContent(draft.portable.content) ||
    (tab !== undefined &&
      (tab.ownerHostId !== draft.ownerHostId ||
        tab.generation > tab.syncedGeneration ||
        !landingDraftShownNow(tab)))
  )
    return null;
  return {
    kind: "landing",
    ...commonFields(
      draft.draftId,
      draft.portable.content,
      draft.lastTouchedAt,
      LANDING_DRAFT_TITLE_FALLBACK,
    ),
    open: tab !== undefined && landingDraftOpenHere(tab),
    ownerHostId: draft.ownerHostId,
    foreign: true,
    poolDraft: draft,
    poolScopeId: input.poolScopeId,
  };
}

function poolChatRow(
  input: DraftInventoryInput,
  draft: DraftDocument,
): DraftInventoryRow | null {
  if (draft.kind !== "chat-composer" && draft.kind !== "new-chat") return null;
  const { draftId, ownerHostId, lastTouchedAt, target, portable } = draft;
  const { epicId, chatId } = target;
  if (epicId === null || isEmptyLandingDraftContent(portable.content))
    return null;
  const fields = {
    ownerHostId,
    epicId,
    foreign: true,
    poolDraft: draft,
    poolScopeId: input.poolScopeId,
  };
  if (draft.kind === "new-chat") {
    const patch = input.newChat[epicId];
    return {
      ...fields,
      kind: "new-chat",
      ...commonFields(
        draftId,
        portable.content,
        lastTouchedAt,
        NEW_CHAT_TITLE_FALLBACK,
      ),
      open: false,
      epicTitle:
        (patch?.draftId === draftId ? patch.epicTitle : null) ??
        EPIC_TITLE_FALLBACK,
    };
  }
  if (chatId === null) return null;
  const key = chatDraftKey({ epicId, chatId });
  const local = input.composer[key];
  const titles = local?.draftId === draftId ? local : null;
  const chatTitle = titles?.chatTitle ?? CHAT_TITLE_FALLBACK;
  return {
    ...fields,
    kind: "chat",
    ...commonFields(draftId, portable.content, lastTouchedAt, chatTitle),
    // The tile follows the migrated chat. Titles and deletes use the stored draft address.
    open: input.openChatDraftKeys.has(
      chatDraftKey({ epicId, chatId: cloudChatIdOf(chatId) }),
    ),
    chatId,
    chatTitle,
    epicTitle: titles?.epicTitle ?? EPIC_TITLE_FALLBACK,
  };
}

/**
 * Owner hosts every chat / new-chat row would route through, for the hook to
 * intersect with the live session registry. Same resolution as the rows
 * below, so a row can never be listed for a host the intersection dropped.
 */
export function draftInventoryOwnerHostIds(
  composer: Partial<Record<string, DraftState>>,
  newChat: Readonly<Record<string, NewConversationModalDraftPatch | undefined>>,
): ReadonlyArray<string> {
  const hostIds = new Set<string>();
  for (const draft of Object.values(composer)) {
    if (draft === undefined || draft.ownerHostId === null) continue;
    hostIds.add(draft.ownerHostId);
  }
  for (const [epicId, patch] of Object.entries(newChat)) {
    if (patch === undefined) continue;
    const hostId = newChatOwnerHostId(epicId, patch);
    if (hostId !== null) hostIds.add(hostId);
  }
  return [...hostIds];
}

function newChatOwnerHostId(
  epicId: string,
  patch: NewConversationModalDraftPatch,
): string | null {
  return patch.ownerHostId ?? newChatBoundHostId(epicId);
}

function landingRows(
  input: DraftInventoryInput,
): ReadonlyArray<DraftInventoryRow> {
  const activeId = input.scope.activeDraftId;
  const rows: DraftInventoryRow[] = [];
  for (const draft of input.landing) {
    if (
      draft.id === activeId ||
      landingDraftPresentation(draft.id, input.landingRetirementView) !==
        "allowed"
    )
      continue;
    if (isEmptyLandingDraftContent(draft.content)) continue;
    // Another account's New task or New factory stays hidden, and kept.
    if (!landingDraftShownNow(draft)) continue;
    rows.push({
      kind: "landing",
      ...commonFields(
        draft.id,
        draft.content,
        draft.lastTouchedAt,
        LANDING_DRAFT_TITLE_FALLBACK,
      ),
      open: landingDraftOpenHere(draft),
      foreign: landingRowIsForeign(draft),
      ownerHostId: draft.ownerHostId,
    });
  }
  return rows;
}

function chatRows(
  input: DraftInventoryInput,
): ReadonlyArray<DraftInventoryRow> {
  const rows: DraftInventoryRow[] = [];
  for (const [key, draft] of Object.entries(input.composer)) {
    if (draft === undefined) continue;
    const address = chatDraftAddressFromKey(key);
    const { draftId, ownerHostId } = draft;
    if (address === null || draftId === null || ownerHostId === null) {
      continue;
    }
    if (!input.liveSessionHostIds.has(ownerHostId)) continue;
    if (isEmptyLandingDraftContent(draft.content)) continue;
    // A textless chat draft falls back to the chat it belongs to - which is
    // itself `Chat` when no local composer has named it yet.
    const chatTitle = draft.chatTitle ?? CHAT_TITLE_FALLBACK;
    rows.push({
      kind: "chat",
      ...commonFields(draftId, draft.content, draft.lastTouchedAt, chatTitle),
      deleteWitness:
        draft.origin === "own" && draft.generation === draft.syncedGeneration
          ? listedDeleteWitness(ownerHostId, draftId, draft.hostRevision)
          : null,
      open: input.openChatDraftKeys.has(key),
      foreign: draft.origin === "replica",
      chatId: address.chatId,
      epicId: address.epicId,
      ownerHostId,
      chatTitle,
      epicTitle: draft.epicTitle ?? EPIC_TITLE_FALLBACK,
    });
  }
  return rows;
}

function newChatRows(
  input: DraftInventoryInput,
): ReadonlyArray<DraftInventoryRow> {
  const rows: DraftInventoryRow[] = [];
  for (const [epicId, patch] of Object.entries(input.newChat)) {
    if (patch === undefined) continue;
    const { draftId, content } = patch;
    if (draftId === null || content === null) continue;
    const host = newChatOwnerHostId(epicId, patch);
    const ownerHostId = host === POOL_HOST_ID ? null : host;
    if (
      ownerHostId === null
        ? input.cloudCopyDraftIds?.has(draftId) !== true
        : !input.liveSessionHostIds.has(ownerHostId)
    )
      continue;
    if (isEmptyLandingDraftContent(content)) continue;
    rows.push({
      kind: "new-chat",
      ...commonFields(
        draftId,
        content,
        patch.lastTouchedAt,
        NEW_CHAT_TITLE_FALLBACK,
      ),
      // A modal is never a tile, and its draft never replicates.
      open: false,
      foreign: false,
      epicId,
      ownerHostId,
      epicTitle: patch.epicTitle ?? EPIC_TITLE_FALLBACK,
    });
  }
  return rows;
}

function commonFields(
  id: string,
  content: JsonContent,
  lastTouchedAt: number,
  fallback: string,
): Omit<DraftInventoryRowFields, "open" | "foreign"> {
  return {
    id,
    preview: draftPreviewText(content, fallback),
    content,
    lastTouchedAt,
  };
}

/**
 * The whole document flattened onto one run of text. An image-only draft has
 * no derived text, and the fallback is PER KIND - the same shape
 * `landingDraftDisplayTitle` gives the tab strip, but a chat row names its
 * chat and a new-agent row says so, rather than reading `New task` in an
 * epic it has nothing to do with.
 */
function draftPreviewText(content: JsonContent, fallback: string): string {
  const text = extractPlainTextFromComposerJSONContent(content)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, PREVIEW_LIMIT);
  return text.length > 0 ? text : fallback;
}

/**
 * Which surface a row belongs to, in the words the inventory gives it.
 *
 * A chat or new-agent row ALWAYS names itself, under either filter: the row's
 * own first line is the draft's text, and text does not say which chat it was
 * being typed into. The epic prefix is the part that is conditional, because
 * inside one epic naming it on every row is noise.
 *
 * A new-task row is the exception and carries nothing under `current` - a
 * new task's draft has no sub-surfaces to tell apart, so the chip would
 * repeat what the filter already said.
 */
export function draftRowSourceChip(
  row: DraftInventoryRow,
  scopeEpicId: string | null,
  filter: DraftInventoryFilter,
): string | null {
  if (row.kind === "landing") {
    return filter === "all" ? "New task" : null;
  }
  const name = row.kind === "chat" ? row.chatTitle : NEW_CHAT_TITLE_FALLBACK;
  return row.epicId === scopeEpicId ? name : `${row.epicTitle} · ${name}`;
}

/**
 * The highlight, falling back to the first row. A highlight that no longer
 * names a listed row (its draft was deleted) is dropped
 * rather than left pointing at nothing.
 */
export function resolveSelectedId(
  rows: ReadonlyArray<DraftInventoryRow>,
  highlightedId: string | null,
): string | null {
  if (highlightedId !== null && rows.some((row) => row.id === highlightedId)) {
    return highlightedId;
  }
  return rows.at(0)?.id ?? null;
}

/** The row a deletion should leave highlighted: the next one, else the previous. */
export function neighbourRowId(
  rows: ReadonlyArray<DraftInventoryRow>,
  deletedId: string,
): string | null {
  const index = rows.findIndex((row) => row.id === deletedId);
  if (index === -1) return null;
  const remaining = rows.filter((row) => row.id !== deletedId);
  return remaining.at(Math.min(index, remaining.length - 1))?.id ?? null;
}
