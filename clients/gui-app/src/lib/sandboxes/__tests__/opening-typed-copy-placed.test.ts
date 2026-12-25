/**
 * Where the text typed during a start goes once the start is over, and what
 * becomes of the draft that kept it meanwhile.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { toast } from "sonner";
import { forkLandingDraftInPlace } from "@/lib/drafts/landing-draft-fork";
import { appLogger } from "@/lib/logger";
import { landingDraftKey } from "@/lib/persist/keys";
import {
  loseStartPageAnswer,
  startPageCreateGoesOut,
} from "@/lib/sandboxes/__tests__/start-page-send.fixture";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { returnedNewChatDraftId } from "@/lib/sandboxes/pending-sandbox-send";
import { forkWithStartPageOpening } from "@/lib/sandboxes/start-page-opening";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import {
  restorePhoneNewChat,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  isOpenLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  holdOpeningText,
  readOpeningSend,
} from "@/stores/sandboxes/opening-send-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  EMPTY_BOX,
  KINDS,
  MESSAGE,
  SEND_CHAT_ID,
  SEND_ID,
  SEND_IN_TASK,
  START_DRAFT_ID,
  START_PAGE,
  START_TASK,
  SURFACE,
  USER_ID,
  closeWindow,
  copyWaitOver,
  doc,
  mountOpenings,
  onlyCopy,
  otherDrafts,
  otherTexts,
  refuseWrites,
  startWindow,
  storageNow,
  unmountCopies,
  unmountOpenings,
} from "./opening-typed-copy.fixture";

const TYPED = doc("and then the tests");
const LONGER = doc("and then the tests too");
const BOTH = doc("fix the login bug", "and then the tests");

beforeEach(startWindow);

afterEach(() => {
  vi.restoreAllMocks();
  closeWindow();
});

function startPageText() {
  return useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === START_DRAFT_ID)?.content;
}

/** Storage that refuses the typed text in entries named with `name`. */
function storageThatRefuses(name: string) {
  const state = { refuses: true, refusals: 0 };
  refuseWrites((key, value) => {
    const refused =
      state.refuses &&
      key.includes(name) &&
      value.includes("and then the tests");
    if (refused) state.refusals += 1;
    return refused;
  });
  return {
    refusals: () => state.refusals,
    takeWrites: () => {
      state.refuses = false;
    },
  };
}

function pressRetry(action: unknown): void {
  if (
    typeof action !== "object" ||
    action === null ||
    !("onClick" in action) ||
    typeof action.onClick !== "function"
  )
    throw new Error("expected a Retry");
  Reflect.apply(action.onClick, action, [
    new MouseEvent("click", { cancelable: true }),
  ]);
}

function savedWith(text: string): readonly string[] {
  return storageNow().flatMap(([key, value]) =>
    value.includes(text) ? [key] : [],
  );
}

describe.each(KINDS)("the draft of text typed for $name", (kind) => {
  it.each([
    { box: "still has the text", last: TYPED },
    { box: "was emptied just before", last: EMPTY_BOX },
  ])("goes at the delivery when the box $box", async ({ last }) => {
    kind.send();
    kind.type(TYPED);
    await copyWaitOver();
    expect(otherTexts()).toEqual([TYPED]);
    const untouched = kind.chatDraft();
    kind.type(last);

    kind.deliver();

    expect(kind.chatDraft()).toEqual(last === TYPED ? TYPED : untouched);
    expect(otherTexts()).toEqual([]);
    await copyWaitOver();
    expect(otherTexts()).toEqual([]);
  });

  it("stays while storage refuses the chat's draft, and goes once a Retry stores it", async () => {
    kind.send();
    kind.type(TYPED);
    await copyWaitOver();
    const failed = vi.spyOn(toast, "error").mockReturnValue("toast");
    const storage = storageThatRefuses("composer-drafts");

    kind.deliver();

    expect(storage.refusals()).toBeGreaterThan(0);
    expect(kind.isOpen()).toBe(false);
    expect(otherTexts()).toEqual([TYPED]);

    storage.takeWrites();
    pressRetry(failed.mock.lastCall?.[1]?.action);
    await vi.advanceTimersByTimeAsync(0);

    expect(otherTexts()).toEqual([]);
    expect(kind.chatDraft()).toEqual(TYPED);
    expect(savedWith("and then the tests")).toHaveLength(1);
  });

  it("stays when the chat's draft can't be written at all", async () => {
    kind.send();
    kind.type(TYPED);
    await copyWaitOver();
    const { replaceDraft } = useComposerDraftStore.getState();
    onTestFinished(() => {
      useComposerDraftStore.setState({ replaceDraft });
    });
    useComposerDraftStore.setState({
      replaceDraft: (address, content, selection) => {
        replaceDraft(address, content, selection);
        throw new Error("not stored");
      },
    });

    kind.deliver();

    expect(kind.isOpen()).toBe(false);
    expect(otherTexts()).toEqual([TYPED]);
  });

  it("delivers without throwing when storage refuses removing the typed-text draft", async () => {
    kind.send();
    kind.type(TYPED);
    await copyWaitOver();
    const warn = vi.spyOn(appLogger, "warn");
    refuseWrites((key) => key.startsWith(landingDraftKey(USER_ID)));

    expect(() => kind.deliver()).not.toThrow();

    expect(kind.chatDraft()).toEqual(TYPED);
    expect(kind.isOpen()).toBe(false);
    expect(
      warn.mock.calls.some(
        ([message]) =>
          message === "[opening-send] could not remove typed-text draft",
      ),
    ).toBe(true);
  });
});

describe("a Start page's message that comes back", () => {
  it.each([
    { box: "still has the text", last: TYPED, together: BOTH },
    { box: "was emptied just before", last: EMPTY_BOX, together: MESSAGE },
  ])(
    "has the typed text below it once, and the text's own draft goes, when the box $box",
    async ({ last, together }) => {
      START_PAGE.send();
      START_PAGE.type(TYPED);
      await copyWaitOver();
      START_PAGE.type(last);

      useStagedSandboxStore.getState().cancel(SURFACE);

      expect(startPageText()).toEqual(together);
      expect(otherTexts()).toEqual([]);
    },
  );

  it("leaves the typed text in a draft of its own when the message's draft was deleted", () => {
    START_PAGE.send();
    START_PAGE.type(TYPED);
    const { attempt } = startPageCreateGoesOut(
      START_DRAFT_ID,
      SURFACE,
      START_TASK,
    );
    forkWithStartPageOpening(START_DRAFT_ID, () =>
      forkLandingDraftInPlace(START_DRAFT_ID),
    );
    useLandingDraftStore.getState().deleteDraft(onlyCopy().id);

    draftRuntimeRegistry.complete(attempt);

    expect(otherTexts()).toEqual([TYPED]);
    expect(isOpenLandingDraft(onlyCopy())).toBe(false);
  });

  it("keeps the typed text in a draft of its own when the message's draft takes no edit", async () => {
    START_PAGE.send();
    START_PAGE.type(TYPED);
    vi.spyOn(draftRuntimeRegistry, "getOrHydrate").mockReturnValue(null);

    useStagedSandboxStore.getState().cancel(SURFACE);
    const { id } = onlyCopy();
    await copyWaitOver();

    expect(otherDrafts()).toMatchObject([{ id, content: TYPED }]);
    expect(startPageText()).toEqual(MESSAGE);
  });

  it("writes a fresh draft for the typed text when its saved copy was deleted and the message's draft takes no edit", async () => {
    START_PAGE.send();
    START_PAGE.type(TYPED);
    await copyWaitOver();
    const deletedId = onlyCopy().id;
    useLandingDraftStore.getState().deleteDraft(deletedId);
    expect(otherDrafts()).toEqual([]);
    vi.spyOn(draftRuntimeRegistry, "getOrHydrate").mockReturnValue(null);

    useStagedSandboxStore.getState().cancel(SURFACE);

    expect(onlyCopy().id).not.toBe(deletedId);
    expect(otherTexts()).toEqual([TYPED]);
    expect(isOpenLandingDraft(onlyCopy())).toBe(false);
    expect(startPageText()).toEqual(MESSAGE);
  });

  it("does not take the typed text when its task exists though this window did not place it", async () => {
    START_PAGE.send();
    START_PAGE.type(TYPED);
    const { attempt } = startPageCreateGoesOut(
      START_DRAFT_ID,
      SURFACE,
      START_TASK,
    );
    await copyWaitOver();
    loseStartPageAnswer(START_DRAFT_ID, START_TASK, MESSAGE);
    // The answer is in before the submission lets go of the draft.
    useInitialChatHandoffStore.setState(({ handoffs }) => ({
      handoffs: Object.fromEntries(
        Object.entries(handoffs).map(([key, row]) => [
          key,
          row.opening === undefined
            ? row
            : { ...row, opening: { ...row.opening, committed: true } },
        ]),
      ),
    }));

    draftRuntimeRegistry.complete(attempt);

    expect(START_PAGE.chatDraft()).toEqual(TYPED);
    expect(startPageText()).toEqual(MESSAGE);
    expect(otherTexts()).toEqual([]);
    expect(START_PAGE.isOpen()).toBe(false);
  });
});

it("a send that ended while no driver was mounted leaves the last typed text in Drafts, once", async () => {
  SEND_IN_TASK.send();
  SEND_IN_TASK.type(TYPED);
  unmountCopies();
  unmountOpenings();
  // A word that was being composed as the driver went.
  holdOpeningText(SEND_CHAT_ID, LONGER);
  usePendingSandboxSendStore.setState({ sends: {} });
  expect(otherTexts()).toEqual([TYPED]);

  mountOpenings();
  await copyWaitOver();

  expect(readOpeningSend(SEND_CHAT_ID)).toBeNull();
  expect(otherTexts()).toEqual([LONGER]);
  expect(isOpenLandingDraft(onlyCopy())).toBe(false);
});

it("text typed above a New bot box keeps its own draft while storage refuses the box, until a Retry stores it", async () => {
  onTestFinished(() => useNewConversationModalStore.getState().resetForTests());
  SEND_IN_TASK.send();
  SEND_IN_TASK.type(TYPED);
  await copyWaitOver();
  // The message goes back into the box as its send ends.
  restorePhoneNewChat("epic-1", {
    draftId: returnedNewChatDraftId(SEND_ID),
    content: MESSAGE,
    settings: PICKED_SETTINGS,
    picked: undefined,
    captures: undefined,
    destination: null,
  });
  const failed = vi.spyOn(toast, "error").mockReturnValue("toast");
  const storage = storageThatRefuses("new-conversation-drafts");

  usePendingSandboxSendStore.setState({ sends: {} });
  await vi.advanceTimersByTimeAsync(0);

  const box = () =>
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
      ?.content;
  // Nothing is left on its way: the box is shown.
  expect(readOpeningSend(SEND_CHAT_ID)).toBeNull();
  expect(box()).toEqual(BOTH);
  expect(storage.refusals()).toBeGreaterThan(0);
  expect(otherTexts()).toEqual([TYPED]);

  storage.takeWrites();
  pressRetry(failed.mock.lastCall?.[1]?.action);
  await vi.advanceTimersByTimeAsync(0);

  expect(otherTexts()).toEqual([]);
  expect(box()).toEqual(BOTH);
  expect(savedWith("and then the tests")).toHaveLength(1);
});

it("finishes placing typed text in the New bot box without throwing when storage refuses removing the typed-text draft", async () => {
  onTestFinished(() => useNewConversationModalStore.getState().resetForTests());
  SEND_IN_TASK.send();
  SEND_IN_TASK.type(TYPED);
  await copyWaitOver();
  restorePhoneNewChat("epic-1", {
    draftId: returnedNewChatDraftId(SEND_ID),
    content: MESSAGE,
    settings: PICKED_SETTINGS,
    picked: undefined,
    captures: undefined,
    destination: null,
  });
  const warn = vi.spyOn(appLogger, "warn");
  refuseWrites((key) => key.startsWith(landingDraftKey(USER_ID)));

  usePendingSandboxSendStore.setState({ sends: {} });
  await expect(vi.advanceTimersByTimeAsync(0)).resolves.toBe(vi);

  expect(readOpeningSend(SEND_CHAT_ID)).toBeNull();
  expect(
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
      ?.content,
  ).toEqual(BOTH);
  expect(
    warn.mock.calls.some(
      ([message]) =>
        message === "[opening-send] could not remove typed-text draft",
    ),
  ).toBe(true);
});
