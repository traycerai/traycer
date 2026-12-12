/**
 * Text typed while the window starts, before the chat's host answers: the
 * dock keeps the same editor through the live snapshot, and the toolbar says
 * nothing about a default provider until the chat confirms its own. Setup:
 * `chat-tile-startup-handoff-test-support.tsx`.
 */
import {
  address,
  answers,
  dockOrder,
  draftStore,
  harnessRow,
  installChatTileStartupHandoffHooks,
  providerRow,
  restoredPlacementUi,
  savedText,
  setCommittedSettings,
  TILE,
  tileUi,
} from "./chat-tile-startup-handoff-test-support";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";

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
