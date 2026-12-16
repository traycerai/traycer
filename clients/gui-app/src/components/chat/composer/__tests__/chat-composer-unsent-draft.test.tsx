/**
 * An unsent chat's message box (`RestoredChatDraft.unsent`): a new task's box
 * before its create is answered. It starts from the text it was given, hands
 * each edit to its owner instead of saving a draft, counts what is typed as a
 * message though no stored row says so, and draws the toolbar as it is. Setup:
 * `chat-tile-startup-handoff-test-support.tsx`.
 */
import type { ReactNode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import { STUB_ANNOTATION_ELEMENT } from "@/lib/browser-view/annotation/__tests__/browser-annotation-fixtures";
import type { RestoredChatDraft } from "@/lib/composer/restored-chat-draft";
import {
  address,
  answers,
  draftStore,
  harnessRow,
  installChatTileStartupHandoffHooks,
  queryClient,
  TILE,
  TooltipProvider,
} from "./chat-tile-startup-handoff-test-support";
import { QueryClientProvider } from "@tanstack/react-query";

installChatTileStartupHandoffHooks();

// On a phone the first message's running turn shows Queue instead of Stop
// while the box holds something to send, which is how the gate shows.
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => true,
}));

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function storedAnnotation(): BrowserAnnotationRecord {
  const source = {
    kind: "browser",
    tabId: "t-1",
    sessionId: "s-1",
    origin: "https://example.com",
    pageUrl: "https://example.com/",
    pageTitle: "Example Domain",
  } as const;
  return {
    kind: "browser-annotation",
    annotationId: "ann-stored",
    tabId: source.tabId,
    sessionId: source.sessionId,
    origin: source.origin,
    pageUrl: source.pageUrl,
    pageTitle: source.pageTitle,
    source,
    capturedAt: 1_700_000_000_000,
    comment: "annotate",
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [STUB_ANNOTATION_ELEMENT],
    imageFileName: "browser-annotation-ann-stored.png",
    imageHash: "hash-ann-stored",
    droppedElementCount: 0,
  };
}

function unsentDraft(
  start: JsonContent | null,
  hold: (content: JsonContent) => void,
  onConfirmation: RestoredChatDraft["onConfirmation"],
): RestoredChatDraft {
  return {
    mayEdit: () => true,
    onConfirmation,
    unsent: {
      start,
      startSelection: null,
      hold,
      holdSelection: () => undefined,
    },
  };
}

/** The new task's box before its chat draws its own, as the opening record mounts it. */
async function openingBox(
  restoredDraft: RestoredChatDraft | undefined,
): Promise<ReactNode> {
  const { OpeningChatComposerOwner } =
    await import("../restored-chat-composer");
  const { ThemeProvider } = await import("@/providers/theme-provider");
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider delayDuration={0}>
          <OpeningChatComposerOwner
            tile={TILE}
            hostId="host-1"
            preLive={{
              isActive: true,
              settingsSeed: SETTINGS,
              workspaceControls: null,
              onSubmitMessage: null,
              topSpacing: "normal",
              restoredDraft,
            }}
            routeMatches
            presented
            liveReadOnly={false}
            composing={false}
          >
            {null}
          </OpeningChatComposerOwner>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

async function mountUnsent(
  start: JsonContent | null,
  hold: (content: JsonContent) => void,
) {
  return render(await openingBox(unsentDraft(start, hold, undefined)));
}

/** The box with its confirmation held, as the owner holds it until the create is answered. */
async function mountConfirmable(
  start: JsonContent | null,
  startSelection: { readonly from: number; readonly to: number } | null,
) {
  const held: { confirm: (() => void) | null } = { confirm: null };
  const draft = unsentDraft(start, vi.fn(), (confirm) => {
    held.confirm = confirm;
    return () => {
      held.confirm = null;
    };
  });
  if (draft.unsent === undefined) throw new Error("expected an unsent draft");
  const view = render(
    await openingBox({ ...draft, unsent: { ...draft.unsent, startSelection } }),
  );
  await waitFor(() => expect(held.confirm).not.toBeNull());
  return {
    view,
    confirm: () => {
      held.confirm?.();
    },
  };
}

function storedRow() {
  return draftStore.selectComposerDraft(
    draftStore.useComposerDraftStore.getState().drafts,
    address,
  );
}

describe("an unsent chat's message box", () => {
  it("starts from the text it was given", async () => {
    await mountUnsent(doc("Fix the build"), vi.fn());

    expect((await screen.findByRole("textbox")).textContent).toContain(
      "Fix the build",
    );
  });

  it("starts with the caret where the held text left it", async () => {
    const hold = vi.fn<(content: JsonContent) => void>();
    const draft = unsentDraft(doc("Fix the build"), hold, undefined);
    if (draft.unsent === undefined) throw new Error("expected an unsent draft");
    // After "Fix": position 1 opens the paragraph, then three characters.
    render(
      await openingBox({
        ...draft,
        unsent: { ...draft.unsent, startSelection: { from: 4, to: 4 } },
      }),
    );
    const editor = await screen.findByRole("textbox");

    act(() => {
      editor.focus();
    });
    await userEvent.keyboard("X");

    await waitFor(() => expect(hold).toHaveBeenCalled());
    expect(JSON.stringify(hold.mock.lastCall?.[0])).toContain("FixX the build");
  });

  it("hands the caret to its owner with each edit", async () => {
    const hold = vi.fn<(content: JsonContent) => void>();
    const holdSelection =
      vi.fn<
        (selection: { readonly from: number; readonly to: number }) => void
      >();
    const draft = unsentDraft(null, hold, undefined);
    if (draft.unsent === undefined) throw new Error("expected an unsent draft");
    render(
      await openingBox({
        ...draft,
        unsent: { ...draft.unsent, holdSelection },
      }),
    );

    await userEvent.type(await screen.findByRole("textbox"), "abc");
    await waitFor(() =>
      expect(holdSelection.mock.lastCall?.[0]).toEqual({ from: 4, to: 4 }),
    );
  });

  it("starts empty and holds only its own text when a row holds text from elsewhere", async () => {
    draftStore.useComposerDraftStore
      .getState()
      .replaceDraft(address, doc("earlier"), null);
    const hold = vi.fn<(content: JsonContent) => void>();
    await mountUnsent(null, hold);
    const editor = await screen.findByRole("textbox");
    expect(editor.textContent).not.toContain("earlier");

    await userEvent.type(editor, "mine");

    await waitFor(() => expect(hold).toHaveBeenCalled());
    const held = JSON.stringify(hold.mock.lastCall?.[0]);
    expect(held).toContain("mine");
    expect(held).not.toContain("earlier");
  });

  it("hands each edit to its owner and saves no draft row", async () => {
    const hold = vi.fn<(content: JsonContent) => void>();
    await mountUnsent(null, hold);
    const editor = await screen.findByRole("textbox");

    await userEvent.type(editor, "abc");

    await waitFor(() => expect(hold).toHaveBeenCalled());
    expect(JSON.stringify(hold.mock.lastCall?.[0])).toContain("abc");
    expect(
      draftStore.selectComposerDraft(
        draftStore.useComposerDraftStore.getState().drafts,
        address,
      ),
    ).toBeUndefined();
  });

  describe("whether it holds a message to send", () => {
    function showToolbar(): void {
      answers.showToolbar = true;
      answers.harnesses = [harnessRow("claude", {})];
    }

    const queue = (): HTMLElement | null =>
      screen.queryByRole("button", { name: "Queue" });

    it("counts what is typed, though no stored row holds it", async () => {
      showToolbar();
      await mountUnsent(null, vi.fn());
      await screen.findByRole("button", { name: "Stop" });
      expect(queue()).toBeNull();

      await userEvent.type(await screen.findByRole("textbox"), "Then list PRs");

      await waitFor(() => expect(queue()).not.toBeNull());
    });

    it("counts the text it starts from", async () => {
      showToolbar();
      await mountUnsent(doc("Fix the build"), vi.fn());

      await waitFor(() => expect(queue()).not.toBeNull());
    });

    it("stops counting once the text is deleted", async () => {
      showToolbar();
      await mountUnsent(null, vi.fn());
      const editor = await screen.findByRole("textbox");
      await userEvent.type(editor, "a");
      await waitFor(() => expect(queue()).not.toBeNull());

      await userEvent.type(editor, "{Backspace}");

      await waitFor(() => expect(queue()).toBeNull());
    });
  });

  it("draws Stop as a live one, and inert, before the chat can act", async () => {
    answers.showToolbar = true;
    answers.harnesses = [harnessRow("claude", {})];
    await mountUnsent(null, vi.fn());

    const stop = await screen.findByTestId("chat-stop-button");

    expect(stop.hasAttribute("disabled")).toBe(false);
    expect(stop.closest("[inert]")).not.toBeNull();
  });

  it("draws no attachment strip over an annotation the stored draft holds, which its remove button could write", async () => {
    draftStore.useComposerDraftStore
      .getState()
      .addBrowserAnnotation(address, storedAnnotation());
    const view = await mountUnsent(null, vi.fn());
    await screen.findByRole("textbox");
    expect(screen.queryByTestId("browser-annotation-cards")).toBeNull();

    view.rerender(await openingBox(undefined));

    await waitFor(() =>
      expect(screen.queryByTestId("browser-annotation-cards")).not.toBeNull(),
    );
  });

  it("draws the real model picker, where an ordinary restored draft draws the loading one", async () => {
    answers.showToolbar = true;
    answers.harnesses = [harnessRow("claude", {})];
    const view = await mountUnsent(null, vi.fn());

    expect(await screen.findByRole("button", { name: "sonnet" })).toBeTruthy();

    view.rerender(await openingBox({ mayEdit: () => true }));

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "sonnet" })).toBeNull(),
    );
  });
});

describe("an unsent chat's box at the create's answer", () => {
  it("leaves a row that holds text from elsewhere below the person's own, instead of writing the box over it", async () => {
    const { confirm } = await mountConfirmable(null, null);
    await userEvent.type(await screen.findByRole("textbox"), "mine");
    const both: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "earlier" }] },
        { type: "paragraph", content: [{ type: "text", text: "mine" }] },
      ],
    };

    // The ack appends the held text below the row's, before the box takes it.
    act(() => {
      draftStore.useComposerDraftStore
        .getState()
        .replaceDraft(address, both, null);
      confirm();
    });

    const stored = JSON.stringify(storedRow()?.content);
    expect(stored).toContain("earlier");
    expect(stored).toContain("mine");
  });

  it("writes the box's selection when the row already holds all of its text", async () => {
    const { confirm } = await mountConfirmable(null, null);
    await userEvent.type(await screen.findByRole("textbox"), "mine");
    act(() => {
      draftStore.useComposerDraftStore
        .getState()
        .replaceDraft(address, doc("mine"), null);
    });
    expect(storedRow()?.selection ?? null).toBeNull();

    act(() => {
      confirm();
    });

    expect(JSON.stringify(storedRow()?.content)).toContain("mine");
    expect(storedRow()?.selection ?? null).not.toBeNull();
  });

  it("stores the row's text then the box's, each once, with the caret where it was in the person's text, below the row", async () => {
    draftStore.useComposerDraftStore
      .getState()
      .replaceDraft(address, doc("earlier"), null);
    const { confirm } = await mountConfirmable(null, null);
    await userEvent.type(await screen.findByRole("textbox"), "mine");
    const both: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "earlier" }] },
        { type: "paragraph", content: [{ type: "text", text: "mine" }] },
      ],
    };

    act(() => {
      draftStore.useComposerDraftStore
        .getState()
        .replaceDraft(address, both, null);
      confirm();
    });

    expect(storedRow()?.content).toEqual(both);
    // The caret is after "mine" (position 5 in the box's own document), below
    // the row's paragraph of "earlier" (7 characters and two boundaries).
    expect(storedRow()?.selection).toEqual({ from: 5 + 9, to: 5 + 9 });
  });

  it("writes nothing for a box with nothing typed, and shows the row once the box follows it", async () => {
    draftStore.useComposerDraftStore
      .getState()
      .replaceDraft(address, doc("earlier"), null);
    const before = storedRow();
    const { view, confirm } = await mountConfirmable(null, null);
    const editor = await screen.findByRole("textbox");
    expect(editor.textContent).not.toContain("earlier");

    act(() => {
      confirm();
    });
    expect(storedRow()).toBe(before);
    view.rerender(await openingBox({ mayEdit: () => true }));

    await waitFor(() =>
      expect(screen.getByRole("textbox").textContent).toContain("earlier"),
    );
    expect(storedRow()).toBe(before);
  });

  it("stores the caret the person moved with no edit, below the row, for a box that started from a held caret", async () => {
    draftStore.useComposerDraftStore
      .getState()
      .replaceDraft(address, doc("earlier"), null);
    const { confirm } = await mountConfirmable(doc("mine"), {
      from: 5,
      to: 5,
    });
    const editor = await screen.findByRole("textbox");
    const text = editor.querySelector("p")?.firstChild;
    if (text === null || text === undefined) throw new Error("no text node");
    act(() => {
      editor.focus();
      // The caret moves after "m", with no key typed.
      window.getSelection()?.setBaseAndExtent(text, 1, text, 1);
      document.dispatchEvent(new Event("selectionchange"));
    });

    act(() => {
      confirm();
    });

    expect(JSON.stringify(storedRow()?.content)).toContain("mine");
    expect(storedRow()?.selection).toEqual({ from: 2 + 9, to: 2 + 9 });
  });
});
