/**
 * Text typed while a first message waits for its computer, in a browser: the
 * real opening, held-send, stage and draft stores with the app's drivers. Both
 * kinds of opening take the same steps, so a test runs over {@link KINDS}.
 */
import { vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { currentDraftOwner } from "@/lib/persist/draft-owner";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  sendStartPage,
  stageTakesStartPage,
} from "@/lib/sandboxes/__tests__/start-page-send.fixture";
import { followOpeningSends } from "@/lib/sandboxes/opening-send-delivery";
import { followTypedCopies } from "@/lib/sandboxes/opening-typed-copy";
import {
  deliverStartPageOpening,
  followStartPageOpenings,
  openStartPageChat,
} from "@/lib/sandboxes/start-page-opening";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  resetLandingDraftsForTests,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import {
  clearOpeningSends,
  holdOpeningText,
  holdStartPageText,
  readOpeningSend,
  readStartPageOpening,
  recordOpeningSend,
  type OpeningSend,
  type StartPageTask,
} from "@/stores/sandboxes/opening-send-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";

export const USER_ID = "user-1";
export const SEND_ID = "send-1";
export const SEND_CHAT_ID = pendingSandboxSendChatId(SEND_ID);
export const START_DRAFT_ID = "start-draft";
export const SURFACE = "start-surface";
export const START_TASK: StartPageTask = {
  epicId: "epic-2",
  chatId: "chat-2",
  hostId: "sandbox-host",
  userId: USER_ID,
};
/** As long as a copy waits after the last key. */
export const COPY_WAIT_MS = 300;

export const MESSAGE = MESSAGE_CONTENT;
export const EMPTY_BOX: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

export function doc(...texts: ReadonlyArray<string>): JsonContent {
  return {
    type: "doc",
    content: texts.map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    })),
  };
}

export interface OpeningKind {
  readonly name: string;
  /** What `openingsWithTypedText` names it by. */
  readonly unsavedId: string;
  /** Send was pressed, and the message waits for its computer. */
  readonly send: () => void;
  /** {@link send}, with no account chosen. */
  readonly sendOnDefaultAccount: () => void;
  readonly type: (content: JsonContent) => void;
  readonly isOpen: () => boolean;
  /** The task has its chat, which takes what was typed. */
  readonly deliver: () => void;
  readonly chatDraft: () => JsonContent;
}

function pressSendInTask(
  mark: Pick<OpeningSend, "accountFollowsDefault">,
): void {
  recordOpeningSend({
    ...mark,
    sendId: SEND_ID,
    epicId: "epic-1",
    instanceId: "opening-tile",
    content: MESSAGE,
    settings: PICKED_SETTINGS,
    createdAt: 1_000,
    typed: null,
    selection: null,
  });
  usePendingSandboxSendStore.setState({
    sends: { [SEND_ID]: pendingSend({}) },
  });
}

/** A Start page draft with the message in it, whose stage takes its Send. */
function stagedStartPageDraft(): void {
  const store = useLandingDraftStore.getState();
  store.createDraftWithId(START_DRAFT_ID, null);
  store.setDraftContent(START_DRAFT_ID, MESSAGE, null);
  stageTakesStartPage(START_DRAFT_ID, SURFACE, "creating");
}

export const SEND_IN_TASK: OpeningKind = {
  name: "a send in a task",
  unsavedId: "epic-1",
  send: () => pressSendInTask({}),
  sendOnDefaultAccount: () => pressSendInTask({ accountFollowsDefault: true }),
  type: (content) => holdOpeningText(SEND_CHAT_ID, content),
  isOpen: () => readOpeningSend(SEND_CHAT_ID) !== null,
  deliver: () =>
    usePendingSandboxSendStore.setState({
      sends: {
        [SEND_ID]: pendingSend({
          delivery: {
            chatId: SEND_CHAT_ID,
            hostId: "sandbox-host",
            sandboxId: "sbx-1",
            readySeconds: 4,
          },
        }),
      },
    }),
  chatDraft: () =>
    readComposerDraftSnapshot({ epicId: "epic-1", chatId: SEND_CHAT_ID })
      .content,
};

export const START_PAGE: OpeningKind = {
  name: "a Start page's first message",
  unsavedId: START_DRAFT_ID,
  send: () => {
    stagedStartPageDraft();
    sendStartPage(START_DRAFT_ID, MESSAGE);
  },
  sendOnDefaultAccount: () => {
    stagedStartPageDraft();
    openStartPageChat({
      draftId: START_DRAFT_ID,
      content: MESSAGE,
      settings: PICKED_SETTINGS,
      accountFollowsDefault: true,
    });
  },
  type: (content) => holdStartPageText(START_DRAFT_ID, { typed: content }),
  isOpen: () => readStartPageOpening(START_DRAFT_ID) !== null,
  deliver: () => deliverStartPageOpening(START_DRAFT_ID, START_TASK),
  chatDraft: () =>
    readComposerDraftSnapshot({
      epicId: START_TASK.epicId,
      chatId: START_TASK.chatId,
    }).content,
};

export const KINDS: ReadonlyArray<OpeningKind> = [SEND_IN_TASK, START_PAGE];

export function signIn(userId: string | null): void {
  useAuthStore.setState(
    userId === null
      ? { status: "signed-out", profile: null, contextMetadata: null }
      : {
          status: "signed-in",
          profile: { userId, userName: userId, email: "" },
          contextMetadata: { userId, username: userId },
        },
  );
}

/** Every draft but the one the Start page's first message was sent from. */
export function otherDrafts(): ReadonlyArray<LandingDraftTab> {
  return useLandingDraftStore
    .getState()
    .drafts.filter(({ id }) => id !== START_DRAFT_ID);
}

export function otherTexts(): ReadonlyArray<JsonContent> {
  return otherDrafts().map(({ content }) => content);
}

/** The one draft there is beside the message's own. */
export function onlyCopy(): LandingDraftTab {
  const drafts = otherDrafts();
  if (drafts.length !== 1)
    throw new Error(`expected one copy, found ${String(drafts.length)}`);
  return drafts[0];
}

/** The wait after the last key is over, and what it wrote is saved. */
export async function copyWaitOver(): Promise<void> {
  await vi.advanceTimersByTimeAsync(COPY_WAIT_MS);
}

/** The saved entries, as another load of the window finds them. */
export function storageNow(): ReadonlyArray<readonly [string, string]> {
  return Object.entries({ ...window.localStorage });
}

const NOTHING = (): void => undefined;
let stopCopies = NOTHING;
let stopOpenings = NOTHING;

export function mountCopies(): void {
  stopCopies = followTypedCopies();
}

export function unmountCopies(): void {
  const stop = stopCopies;
  stopCopies = NOTHING;
  stop();
}

export function mountOpenings(): void {
  const stops = [followOpeningSends(), followStartPageOpenings()];
  stopOpenings = () => stops.forEach((stop) => stop());
}

export function unmountOpenings(): void {
  const stop = stopOpenings;
  stopOpenings = NOTHING;
  stop();
}

/** The window loads again with only what was in `saved`. */
export async function reloadWith(
  saved: ReadonlyArray<readonly [string, string]>,
): Promise<void> {
  clearOpeningSends();
  unmountCopies();
  unmountOpenings();
  draftRuntimeRegistry.resetForTesting();
  resetLandingDraftsForTests();
  window.localStorage.clear();
  for (const [key, value] of saved) window.localStorage.setItem(key, value);
  await useLandingDraftStore.persist.rehydrate();
}

export function startWindow(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  signIn(USER_ID);
  currentDraftOwner();
  mountOpenings();
  mountCopies();
}

export function closeWindow(): void {
  clearOpeningSends();
  unmountCopies();
  unmountOpenings();
  useStagedSandboxStore.setState({ bySurface: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
  useInitialChatHandoffStore.getState().resetForTests();
  useComposerDraftStore.setState({ drafts: {} });
  draftRuntimeRegistry.resetForTesting();
  resetLandingDraftsForTests();
  signIn(null);
  currentDraftOwner();
  // A deleted draft's id stays retired in storage.
  window.localStorage.clear();
  vi.useRealTimers();
}

/** Storage takes no entry that `refused` names, until mocks are restored. */
export function refuseWrites(
  refused: (key: string, value: string) => boolean,
): void {
  const write = window.localStorage.setItem.bind(window.localStorage);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
    if (refused(key, value)) throw new Error("quota exceeded");
    write(key, value);
  });
}
