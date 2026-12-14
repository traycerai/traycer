/**
 * Text typed while the window starts, before the chat's host answers: the
 * dock keeps the same editor through the live snapshot, and the toolbar says
 * nothing about a default provider until the chat confirms its own. Setup:
 * `chat-tile-startup-handoff-test-support.tsx`.
 */
import {
  address,
  answers,
  CHAT,
  ChatLowerDock,
  dockOrder,
  draftStore,
  EPIC,
  harnessRow,
  installChatTileStartupHandoffHooks,
  providerRow,
  queryClient,
  RESTORED_BINDING,
  RestoredChatComposerOwner,
  restoredPlacementUi,
  savedDraft,
  savedText,
  setCommittedSettings,
  surfaceProps,
  Surfaces,
  TILE,
  TileContext,
  tileUi,
  TooltipProvider,
  USER,
} from "./chat-tile-startup-handoff-test-support";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type {
  DraftDestination,
  OpeningDraftResult,
  OpeningNote,
} from "@traycer-clients/shared/opening-chat-draft";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import type { BoundRestoredChatDraft } from "@/lib/composer/restored-chat-draft";

installChatTileStartupHandoffHooks();

describe("text typed before the chat's host answers", () => {
  it("keeps the same editor, parent and text in the dock while the live rows and composer slot arrive", async () => {
    const user = userEvent.setup();
    draftStore.useComposerDraftStore.getState().setSnapshot(
      address,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "saved" }] },
        ],
      },
      null,
    );
    const view = render(restoredPlacementUi("pending", false, null));
    const editor = await screen.findByRole("textbox");
    const parent = editor.parentElement;
    const dock = editor.closest("[data-restored-chat-composer]");
    if (dock === null) throw new Error("the pending editor has no dock");
    expect(dockOrder(dock)).toEqual(["rows:empty", "editor"]);

    await user.click(editor);
    await user.keyboard(" + unsent");
    expect(editor.textContent).toContain("saved + unsent");
    expect(savedText()).not.toContain("unsent");

    view.rerender(restoredPlacementUi("pending", true, null));
    expect(await screen.findByTestId("live-lower-row")).toBeTruthy();

    expect(screen.getByRole("textbox")).toBe(editor);
    expect(editor.parentElement).toBe(parent);
    expect(editor.closest("[data-restored-chat-composer]")).toBe(dock);
    expect(dockOrder(dock)).toEqual(["rows:live", "editor"]);
    expect(document.activeElement).toBe(editor);
    await user.keyboard(" and more");
    expect(editor.textContent).toContain("saved + unsent and more");

    view.rerender(restoredPlacementUi("writable", true, null));

    expect(screen.getByRole("textbox")).toBe(editor);
    expect(editor.parentElement).toBe(parent);
    expect(editor.closest("[data-restored-chat-composer]")).toBe(dock);
    expect(dockOrder(dock)).toEqual(["rows:live", "editor"]);
    expect(savedText()).toContain("saved + unsent and more");
    expect(answers.submit?.sendDisabled).toBe(false);
  });

  async function openingChatFixture() {
    const { RestoredChatComposerSnapshot } =
      await import("../restored-chat-composer");
    const { OpeningDraftEditor } =
      await import("@/lib/composer/restored-chat-draft");
    answers.showToolbar = true;
    answers.harnesses = [harnessRow("claude", {})];
    setCommittedSettings({
      ultracode: false,
      harnessId: "claude",
      model: "sonnet",
      permissionMode: "full_access",
      reasoningEffort: null,
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
    });

    const normalContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "unknown normal" }],
        },
      ],
    };
    draftStore.useComposerDraftStore
      .getState()
      .setSnapshot(address, normalContent, null);
    const normalBefore = savedDraft();
    expect(normalBefore).toBeDefined();

    const scope: DraftDestination = {
      accountId: USER,
      environmentId: null,
      hostId: answers.tabHostId,
      epicId: EPIC,
      chatId: CHAT,
      ownerUserId: USER,
    };
    function openingUi(
      binding: BoundRestoredChatDraft,
      verdict: "pending" | "writable",
    ): ReactNode {
      return (
        <QueryClientProvider client={queryClient}>
          <TooltipProvider delayDuration={0}>
            <RestoredChatComposerOwner
              binding={binding}
              showPending
              liveRouteMatches
              livePresented
              maySettle
              liveReadOnly={false}
              composing={false}
            >
              <RestoredChatComposerSnapshot tile={TILE} verdict={verdict} />
              <ChatLowerDock tile={TILE} onElement={() => undefined}>
                <TileContext value={TILE}>
                  <Surfaces
                    {...surfaceProps(verdict !== "pending", {
                      restoredDraft: { mayEdit: () => true },
                    })}
                  />
                </TileContext>
              </ChatLowerDock>
            </RestoredChatComposerOwner>
          </TooltipProvider>
        </QueryClientProvider>
      );
    }

    return { OpeningDraftEditor, normalBefore, scope, openingUi };
  }

  it("keeps an unknown normal row separate until Keep both exits conflict and opens a clean ordinary Send editor", async () => {
    const { OpeningDraftEditor, normalBefore, scope, openingUi } =
      await openingChatFixture();
    const pendingSave = Promise.withResolvers<boolean>();
    const savedNotes: OpeningNote[] = [];
    const writer = {
      initial: {
        epoch: "epoch-1",
        draftId: "opening-1",
        baseDraftId: normalBefore?.draftId ?? null,
        baseToken: null,
        separate: true,
        unverified: true,
        sequence: 0,
        edited: false,
        text: "",
        selection: null,
      },
      unsaved: false,
      save: vi.fn<(note: OpeningNote) => Promise<boolean>>((note) => {
        savedNotes.push(note);
        return pendingSave.promise;
      }),
      finish: vi.fn<() => Promise<OpeningDraftResult>>(() =>
        Promise.resolve({ kind: "conflict" }),
      ),
    };
    const opening = new OpeningDraftEditor({ ...writer, scope });
    const binding: BoundRestoredChatDraft = {
      ...RESTORED_BINDING,
      opening,
    };

    const user = userEvent.setup();
    const view = render(openingUi(binding, "pending"));
    const editor = await screen.findByRole("textbox");
    expect(editor.textContent).toBe("");
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();

    await user.click(editor);
    await user.keyboard("separate note");
    expect(editor.textContent).toContain("separate note");
    expect(savedNotes.at(-1)?.text).toBe("separate note");

    view.rerender(openingUi(binding, "writable"));
    expect(screen.queryByRole("button", { name: "Keep both" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();

    await act(async () => {
      pendingSave.resolve(true);
      await pendingSave.promise;
    });
    const keepBoth = await screen.findByRole("button", { name: "Keep both" });
    expect(writer.finish).not.toHaveBeenCalled();

    await user.click(keepBoth);

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Keep both" })).toBeNull();
    });
    expect(screen.getByRole("textbox")).toBe(editor);
    expect(editor.textContent).toBe("");
    expect(answers.submit?.sendDisabled).toBe(false);
    expect(answers.submit?.sendDisabledHint).toBeNull();
    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Send",
    });
    expect(send.disabled).toBe(true);
    expect(savedDraft()).toEqual(normalBefore);

    await user.click(editor);
    await user.keyboard("ordinary reply");
    expect(editor.textContent).toBe("ordinary reply");
    expect(send.disabled).toBe(false);
    await user.click(send);
    expect(answers.submitDraft).toHaveBeenCalledTimes(1);
    expect(savedDraft()).toEqual(normalBefore);
    expect(
      draftStore.selectComposerDraft(
        draftStore.useComposerDraftStore.getState().drafts,
        opening.isolated,
      )?.content,
    ).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "ordinary reply" }],
        },
      ],
    });
  });

  it("keeps a private note through hide and restores ordinary Send only by choice when storage is off", async () => {
    const { OpeningDraftEditor, normalBefore, scope, openingUi } =
      await openingChatFixture();
    const { openDraftWriter } =
      await import("@/lib/persist/opening-chat-drafts");
    const { bindAccountPreferences } =
      await import("@/lib/persist/preference-storage");
    const first = new AbortController();
    const second = new AbortController();
    async function open(signal: AbortSignal) {
      const writer = await openDraftWriter(scope, TILE.tileInstanceId, signal);
      if (!writer) throw new Error("Opening writer was not admitted");
      return { ...RESTORED_BINDING, opening: new OpeningDraftEditor(writer) };
    }

    const user = userEvent.setup();
    bindAccountPreferences({ accountId: USER, legacyEmail: null });
    vi.stubGlobal("indexedDB", undefined);
    try {
      const binding = await open(first.signal);
      const view = render(openingUi(binding, "pending"));
      await user.click(await screen.findByRole("textbox"));
      await user.keyboard("memo");
      expect(
        screen.getByText(/Draft not saved on this device.*reload/i),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Keep both" })).toBeNull();
      expect(savedDraft()).toEqual(normalBefore);

      first.abort("left");
      view.unmount();
      const reopened = await open(second.signal);
      const returned = render(openingUi(reopened, "pending"));
      const editor = await screen.findByRole("textbox");
      expect(editor.textContent).toBe("memo");
      returned.rerender(openingUi(reopened, "writable"));
      const keep = await screen.findByRole("button", { name: "Keep both" });
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      await user.click(keep);
      const send = await screen.findByRole<HTMLButtonElement>("button", {
        name: "Send",
      });
      expect(screen.getByRole("textbox")).toBe(editor);
      expect(editor.textContent).toBe("");
      expect(send.disabled).toBe(true);
      expect(answers.submitDraft).not.toHaveBeenCalled();

      await user.click(editor);
      await user.keyboard("ok");
      await user.click(send);
      expect(answers.submitDraft).toHaveBeenCalledTimes(1);
      expect(savedDraft()).toEqual(normalBefore);
    } finally {
      first.abort();
      second.abort();
      bindAccountPreferences(null);
      vi.unstubAllGlobals();
    }
  });

  describe("a signed-out default provider before the chat's own settings are confirmed", () => {
    function settingsOf(harnessId: "claude" | "codex"): ChatRunSettings {
      return {
        ultracode: false,
        harnessId,
        model: harnessId === "claude" ? "sonnet" : "gpt-6.1-sol",
        permissionMode: "supervised",
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      };
    }

    function signedOutCodexAndSignedInClaude(): void {
      answers.harnesses = [harnessRow("claude", {}), harnessRow("codex", {})];
      answers.providers = [
        {
          ...providerRow("claude-code", null),
          auth: {
            status: "authenticated",
            badgeText: null,
            label: null,
            detail: null,
          },
        },
        {
          ...providerRow("codex", null),
          auth: {
            status: "unauthenticated",
            badgeText: null,
            label: null,
            detail: null,
          },
        },
      ];
    }

    it("says nothing about the default provider while pending, nor once the chat confirms a different one", async () => {
      signedOutCodexAndSignedInClaude();
      const view = render(restoredPlacementUi("pending", false, null));
      await screen.findByRole("textbox");

      expect(answers.signedOutToast).not.toHaveBeenCalled();
      expect(screen.queryByTestId("provider-reauth-banner")).toBeNull();

      setCommittedSettings(settingsOf("claude"));
      view.rerender(restoredPlacementUi("writable", true, null));
      await screen.findByRole("textbox");

      expect(answers.signedOutToast).not.toHaveBeenCalled();
      expect(screen.queryByTestId("provider-reauth-banner")).toBeNull();
    });

    it("control: the provider the toolbar falls back to is the signed-out one", async () => {
      signedOutCodexAndSignedInClaude();
      render(restoredPlacementUi("pending", false, null));
      await screen.findByRole("textbox");

      expect(answers.submit?.toolbarStore.getState().selection.harnessId).toBe(
        "codex",
      );
    });

    it("control: a signed-out provider the chat itself confirmed still gets the notice and banner", async () => {
      signedOutCodexAndSignedInClaude();
      const view = render(restoredPlacementUi("pending", false, null));
      await screen.findByRole("textbox");

      setCommittedSettings(settingsOf("codex"));
      view.rerender(restoredPlacementUi("writable", true, null));

      expect(await screen.findByTestId("provider-reauth-banner")).toBeTruthy();
      expect(answers.signedOutToast).toHaveBeenCalledTimes(1);
      expect(answers.signedOutToast).toHaveBeenCalledWith(
        "Codex is signed out",
      );
    });
  });

  describe("an ordinary chat composer, never pending", () => {
    function savedSettings(
      permissionMode: ChatRunSettings["permissionMode"],
    ): ChatRunSettings {
      return {
        ultracode: false,
        harnessId: "claude",
        model: "sonnet",
        permissionMode,
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      };
    }

    it("keeps its model and access triggers when a new saved seed is echoed", async () => {
      answers.showToolbar = true;
      answers.harnesses = [harnessRow("claude", {})];
      setCommittedSettings(savedSettings("supervised"));
      const view = render(tileUi(TILE, true, undefined));
      const model = await screen.findByRole("button", {
        name: "sonnet",
      });
      const access = await screen.findByRole("button", { name: "Supervised" });
      const removed: Node[] = [];
      const watch = new MutationObserver((records) => {
        for (const record of records) removed.push(...record.removedNodes);
      });
      watch.observe(document.body, { childList: true, subtree: true });

      // The person's pick, saved and sent back as the chat's seed.
      setCommittedSettings(savedSettings("full_access"));
      view.rerender(tileUi(TILE, true, undefined));
      await screen.findByRole("button", { name: "Full access" });
      watch.disconnect();

      expect(screen.getByRole("button", { name: "sonnet" })).toBe(model);
      expect(screen.getByRole("button", { name: "Full access" })).toBe(access);
      expect(removed.filter((node) => node.contains(model))).toEqual([]);
    });
  });
});
