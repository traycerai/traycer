import {
  address,
  answers,
  draftStore,
  harnessRow,
  installChatTileStartupHandoffHooks,
  providerRow,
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
  it("waits for the live rows and keeps the draft followed by startup text", async () => {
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
    const view = render(tileUi(TILE, false, undefined));
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.keyboard(" new");
    view.rerender(tileUi(TILE, true, undefined));
    expect((await screen.findByRole("textbox")).textContent).toBe("saved new");
    expect(savedText()).toContain("saved new");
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
      const view = render(tileUi(TILE, false, undefined));
      expect(screen.queryByRole("textbox")).toBeNull();

      expect(answers.signedOutToast).not.toHaveBeenCalled();
      expect(screen.queryByTestId("provider-reauth-banner")).toBeNull();

      setCommittedSettings(settingsOf("claude"));
      view.rerender(tileUi(TILE, true, undefined));
      await screen.findByRole("textbox");

      expect(answers.signedOutToast).not.toHaveBeenCalled();
      expect(screen.queryByTestId("provider-reauth-banner")).toBeNull();
    });

    it("control: the provider the toolbar falls back to is the signed-out one", async () => {
      signedOutCodexAndSignedInClaude();
      render(tileUi(TILE, true, undefined));
      await screen.findByRole("textbox");

      expect(answers.submit?.toolbarStore.getState().selection.harnessId).toBe(
        "codex",
      );
    });

    it("control: a signed-out provider the chat itself confirmed still gets the notice and banner", async () => {
      signedOutCodexAndSignedInClaude();
      const view = render(tileUi(TILE, false, undefined));
      expect(screen.queryByRole("textbox")).toBeNull();

      setCommittedSettings(settingsOf("codex"));
      view.rerender(tileUi(TILE, true, undefined));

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
