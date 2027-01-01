import {
  ACCEPTING_HOST,
  DRAFT_ID,
  MESSAGE,
  mountStartPage,
  type StartPageHarness,
  resetStartPageStores,
  SANDBOX_HOST_ID,
  SURFACE,
  type StartPageHost,
} from "./start-page-chat-harness";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import {
  editableIn,
  editorOf,
  typeInto,
} from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { LandingDraftMirrorMount } from "@/hooks/drafts/use-landing-draft-mirror";
import type {
  UseVoiceDictation,
  UseVoiceDictationArgs,
  VoiceDictationState,
} from "@/hooks/composer/use-voice-dictation";
import { landingPlacementHostId } from "@/lib/drafts/draft-local-edits";
import { deliverStartPageOpening } from "@/lib/sandboxes/start-page-opening";
import { useAuthStore } from "@/stores/auth/auth-store";
import { readStartPageOpening } from "@/stores/sandboxes/opening-send-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  adoptLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

const voice = vi.hoisted(() => ({
  starts: 0,
  cancels: 0,
  onText: null as ((text: string) => void) | null,
}));

vi.mock("@/hooks/composer/use-dictation-availability", () => ({
  useDictationAvailability: () => ({ ready: true, preparing: null }),
}));
vi.mock("@/hooks/composer/use-voice-dictation", () => ({
  useVoiceDictation: (args: UseVoiceDictationArgs): UseVoiceDictation => {
    const [state, setState] = useState<VoiceDictationState>("idle");
    // As the recorder does, it delivers nothing once its session is over.
    voice.onText = state === "idle" ? null : args.onText;
    const start = (): void => {
      voice.starts += 1;
      setState("recording");
    };
    const cancel = (): void => {
      voice.cancels += 1;
      setState("idle");
    };
    return {
      state,
      sessionOpen: state !== "idle",
      errorMessage: null,
      failureClass: null,
      permissionDenied: false,
      start,
      stop: () => setState("idle"),
      toggle: start,
      cancel,
      getStream: () => null,
    };
  },
}));

const TYPED = "and then the tests";
const LATE_WORDS = "said after sending";
const RETURNED = "Your message wasn't sent. It's back in the composer.";
const WAIT = { timeout: 15_000 };

afterEach(() => {
  cleanup();
  resetStartPageStores();
  voice.starts = 0;
  voice.cancels = 0;
  voice.onText = null;
});

function composerPlace(): HTMLElement {
  return screen.getByTestId("landing-composer-place");
}

function composerText(): string {
  return editorOf(editableIn(composerPlace())).getText({
    blockSeparator: "\n",
  });
}

function chat(): HTMLElement {
  return screen.getByTestId("start-page-chat");
}

async function chatShown(): Promise<void> {
  await waitFor(
    () => expect(editorOf(editableIn(chat())).isInitialized).toBe(true),
    WAIT,
  );
}

async function chatGone(): Promise<void> {
  await waitFor(
    () => expect(screen.queryByTestId("start-page-chat")).toBeNull(),
    WAIT,
  );
}

async function sendButton(): Promise<HTMLButtonElement> {
  const send = await screen.findByRole<HTMLButtonElement>(
    "button",
    { name: "Send" },
    WAIT,
  );
  await waitFor(() => expect(send.disabled).toBe(false), WAIT);
  return send;
}

async function pressSend(): Promise<void> {
  fireEvent.click(await sendButton());
  await chatShown();
}

function cancelStart(): void {
  act(() => useStagedSandboxStore.getState().cancel(SURFACE));
}

function pressDictationShortcut(): void {
  const chord = { key: "M", code: "KeyM", ctrlKey: true, shiftKey: true };
  act(() => {
    fireEvent.keyDown(window, chord);
    fireEvent.keyUp(window, chord);
  });
}

async function modelPickerOpen(): Promise<void> {
  const model = within(screen.getByTestId("toolbar-item-model")).getByRole(
    "button",
  );
  await waitFor(
    () => expect(model.getAttribute("aria-expanded")).toBe("true"),
    WAIT,
  );
}

/** The draft holds a folder and belongs to a computer that is off. */
function adoptOnComputerThatIsOff(): void {
  act(() => {
    useLandingDraftStore.getState().addDraftResolvedFolders(DRAFT_ID, [
      {
        path: "/work/app",
        name: "app",
        repoIdentifier: null,
        hostId: "computer-a",
      },
    ]);
    adoptLandingDraft(DRAFT_ID, "computer-a");
  });
}

const WITH_DRAFT_MIRROR: StartPageHost = {
  ...ACCEPTING_HOST,
  beside: <LandingDraftMirrorMount />,
};

const ANSWERED_CODEX_LISTS: StartPageHost["codexLists"] = {
  full: Promise.resolve(),
  scoped: () => undefined,
};

function disabledSignIn(): ProviderCliState["profiles"][number] {
  return {
    profileId: "ambient",
    enabled: false,
    kind: "ambient",
    authType: "oauth",
    label: "Terminal account",
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    accentColor: null,
    ambientDriftNotice: null,
  };
}

describe("a draft of a computer that is off, sent to a new sandbox", () => {
  it("is sent once the sandbox is ready, and the typed text reaches the new chat", async () => {
    const page = await mountStartPage({
      ...WITH_DRAFT_MIRROR,
      accountChosen: false,
    });
    adoptOnComputerThatIsOff();
    await pressSend();
    // Sent with no chosen account: what is typed next is kept under that.
    expect(readStartPageOpening(DRAFT_ID)).toMatchObject({
      accountFollowsDefault: true,
    });
    typeInto(editableIn(chat()), TYPED);

    await act(() => page.sandboxReady());

    await waitFor(() => expect(page.epicCreates()).toHaveLength(1), WAIT);
    expect(JSON.stringify(page.epicCreates()[0])).toContain(MESSAGE);
    await waitFor(
      () =>
        expect(
          JSON.stringify(useComposerDraftStore.getState().drafts),
        ).toContain(TYPED),
      WAIT,
    );
  });

  it("comes back with the typed text and says why when Cancel follows the sandbox waking", async () => {
    const page = await mountStartPage(WITH_DRAFT_MIRROR);
    adoptOnComputerThatIsOff();
    await pressSend();
    typeInto(editableIn(chat()), TYPED);
    await act(() => page.sandboxAwake());
    await waitFor(
      () => expect(landingPlacementHostId()).toBe(SANDBOX_HOST_ID),
      WAIT,
    );

    cancelStart();

    await chatGone();
    await waitFor(
      () => expect(composerText()).toBe(`${MESSAGE}\n${TYPED}`),
      WAIT,
    );
    expect(screen.getByTestId("start-page-returned-line").textContent).toBe(
      RETURNED,
    );
  });
});

describe("dictation around a Start page send", () => {
  it("does not start from its shortcut while the chat is shown", async () => {
    await mountStartPage(ACCEPTING_HOST);
    await pressSend();

    pressDictationShortcut();

    expect(voice.starts).toBe(0);
  });

  it("cancels a recording that runs when Send is pressed, and keeps its late words out", async () => {
    const page = await mountStartPage(ACCEPTING_HOST);
    await sendButton();
    pressDictationShortcut();
    expect(voice.starts).toBe(1);

    fireEvent.keyDown(editableIn(composerPlace()), {
      key: "Enter",
      code: "Enter",
    });
    await chatShown();

    expect.soft(voice.cancels).toBe(1);
    act(() => voice.onText?.(LATE_WORDS));
    expect
      .soft(JSON.stringify(useLandingDraftStore.getState().drafts))
      .not.toContain(LATE_WORDS);
    await act(() => page.sandboxReady());
    await waitFor(() => expect(page.epicCreates()).toHaveLength(1), WAIT);
    expect(JSON.stringify(page.epicCreates()[0])).not.toContain(LATE_WORDS);
  });
});

/**
 * A start whose sandbox finishes with the picked sign-in switched off, the send
 * handed back to its composer.
 */
async function startOnDisabledSignIn(): Promise<{
  readonly page: StartPageHarness;
  readonly enableSignIn: () => Promise<void>;
}> {
  let profiles: ProviderCliState["profiles"] = [];
  const page = await mountStartPage({
    ...ACCEPTING_HOST,
    codexLists: ANSWERED_CODEX_LISTS,
    traycerProfiles: () => profiles,
  });
  await pressSend();
  typeInto(editableIn(chat()), TYPED);
  profiles = [disabledSignIn()];
  await act(() => page.sandboxReady());
  await waitFor(
    () =>
      expect(useStagedSandboxStore.getState().bySurface[SURFACE]?.phase).toBe(
        "handoff",
      ),
    WAIT,
  );
  return {
    page,
    enableSignIn: async () => {
      profiles = [{ ...disabledSignIn(), enabled: true }];
      await act(() => page.sandboxReady());
    },
  };
}

describe("a disabled sign-in while the chat is shown", () => {
  it("ends the start on Choose profile, brings both texts back and opens the model picker", async () => {
    const { page } = await startOnDisabledSignIn();

    fireEvent.click(
      await within(chat()).findByRole(
        "button",
        { name: "Choose profile" },
        WAIT,
      ),
    );

    await chatGone();
    expect(page.epicCreates()).toHaveLength(0);
    await waitFor(
      () => expect(composerText()).toBe(`${MESSAGE}\n${TYPED}`),
      WAIT,
    );
    await modelPickerOpen();
    expect(page.epicCreates()).toHaveLength(0);
  });

  it("holds the send on a ready sandbox until the sign-in is on again", async () => {
    const { page, enableSignIn } = await startOnDisabledSignIn();
    // Another round of answers, so a send that was not held is out by now.
    await act(() => page.sandboxReady());
    expect(page.epicCreates()).toHaveLength(0);

    await enableSignIn();

    await waitFor(() => expect(page.epicCreates()).toHaveLength(1), WAIT);
  });

  it("offers only Enable profile once the create is out", async () => {
    let profiles: ProviderCliState["profiles"] = [];
    const page = await mountStartPage({
      ...ACCEPTING_HOST,
      epicCreate: () => "hang",
      codexLists: ANSWERED_CODEX_LISTS,
      traycerProfiles: () => profiles,
    });
    await pressSend();
    await act(() => page.sandboxReady());
    await waitFor(() => expect(page.epicCreates()).toHaveLength(1), WAIT);
    profiles = [disabledSignIn()];
    await act(() => page.sandboxReady());

    const enable = await within(chat()).findByRole(
      "button",
      { name: "Enable profile" },
      WAIT,
    );
    expect(enable.closest('[data-testid="chat-lower-dock"]')).not.toBeNull();
    const line = within(chat()).getByTestId("sandbox-setup-line");
    expect(line.closest('[data-testid="chat-lower-dock"]')).toBeNull();
    expect(
      within(chat()).queryByRole("button", { name: "Choose profile" }),
    ).toBeNull();
  });
});

describe("a task that arrives while a word is being composed", () => {
  it("gives the new chat the typed text with that word, once", async () => {
    await mountStartPage(ACCEPTING_HOST);
    await pressSend();
    const box = editableIn(chat());
    typeInto(box, TYPED);
    const userId = useAuthStore.getState().profile?.userId;
    if (userId === undefined) throw new Error("expected a signed-in user");
    const task = {
      epicId: "composed-epic",
      chatId: "composed-chat",
      hostId: SANDBOX_HOST_ID,
      userId,
    };

    act(() => {
      fireEvent.compositionStart(box);
      // The keyboard has written the word to the page, and the editor has not
      // read it yet.
      const written = box.querySelector("p")?.firstChild;
      if (!(written instanceof Text))
        throw new Error("expected the typed text");
      written.appendData(" quickly");
      deliverStartPageOpening(DRAFT_ID, task);
    });

    await chatGone();
    expect(readComposerDraftSnapshot(task).content).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: `${TYPED} quickly` }],
        },
      ],
    });
  });
});

/** Sends from a composer expanded to its sheet. */
async function sendExpanded(): Promise<void> {
  await sendButton();
  // jsdom lays nothing out: the desktop offers to expand only a draft that
  // has outgrown its box.
  const editor = editableIn(composerPlace());
  Object.defineProperty(editor, "scrollHeight", { value: 300 });
  Object.defineProperty(editor, "clientHeight", { value: 120 });
  fireEvent.scroll(editor);
  fireEvent.click(
    within(composerPlace()).getByRole("button", { name: "Expand composer" }),
  );
  expect(
    composerPlace().querySelector("[data-composer-expanded]"),
  ).not.toBeNull();
  await pressSend();
}

describe("an expanded composer", () => {
  it("is not expanded when the message comes back", async () => {
    await mountStartPage(ACCEPTING_HOST);
    await sendExpanded();

    cancelStart();

    await chatGone();
    expect(
      composerPlace().querySelector("[data-composer-expanded]"),
    ).toBeNull();
  });

  it("takes no Escape while the chat is shown", async () => {
    await mountStartPage(ACCEPTING_HOST);
    await sendExpanded();

    expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(true);
  });
});

describe("Stop on the setup line", () => {
  it("says the sandbox was stopped even when the list reads it first", async () => {
    const page = await mountStartPage(ACCEPTING_HOST);
    await pressSend();
    await act(() => page.sandboxAwake());
    const stop = await within(chat()).findByTestId(
      "sandbox-setup-stop",
      {},
      WAIT,
    );
    const name = readStagedSandbox(SURFACE)?.target.name;
    fireEvent.click(stop);

    await act(() => page.sandboxStopped());
    await chatGone();
    act(() => page.answerStop());

    await waitFor(
      () =>
        expect(screen.getByTestId("start-page-returned-line").textContent).toBe(
          `Stopped ${name}. ${RETURNED}`,
        ),
      { timeout: 3_000 },
    );
  });
});
