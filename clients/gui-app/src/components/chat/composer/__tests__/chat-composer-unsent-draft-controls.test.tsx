import {
  doc,
  storedAnnotation,
  onStopTurn,
  openingBox,
  mountUnsent,
} from "./chat-composer-unsent-draft-support";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  address,
  answers,
  draftStore,
  harnessRow,
} from "./chat-tile-startup-handoff-test-support";

describe("an unsent chat's message box", () => {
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

  it("passes a Stop press to the opening before the chat can act", async () => {
    answers.showToolbar = true;
    answers.harnesses = [harnessRow("claude", {})];
    await mountUnsent(null, vi.fn());

    const stop = await screen.findByTestId("chat-stop-button");

    expect(stop.hasAttribute("disabled")).toBe(false);
    expect(stop.closest("[inert]")).toBeNull();
    expect(onStopTurn).not.toHaveBeenCalled();
    await userEvent.click(stop);
    expect(onStopTurn).toHaveBeenCalledTimes(1);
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

  it("draws the real model picker before the new task answers", async () => {
    answers.showToolbar = true;
    answers.harnesses = [harnessRow("claude", {})];
    await mountUnsent(null, vi.fn());

    expect(await screen.findByRole("button", { name: "sonnet" })).toBeTruthy();
  });
});
