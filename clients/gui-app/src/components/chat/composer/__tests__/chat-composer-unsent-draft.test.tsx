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
  restoredDraft: RestoredChatDraft,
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
async function mountConfirmable(): Promise<{ readonly confirm: () => void }> {
  const held: { confirm: (() => void) | null } = { confirm: null };
  render(
    await openingBox(
      unsentDraft(null, vi.fn(), (confirm) => {
        held.confirm = confirm;
        return () => {
          held.confirm = null;
        };
      }),
    ),
  );
  await waitFor(() => expect(held.confirm).not.toBeNull());
  return {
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
    const { confirm } = await mountConfirmable();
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
    const { confirm } = await mountConfirmable();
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
});
