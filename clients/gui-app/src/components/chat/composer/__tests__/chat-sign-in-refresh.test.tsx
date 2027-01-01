import { act, fireEvent, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ProvidersAwaitLoginResponse } from "@traycer/protocol/host/provider-schemas";
import {
  answers,
  installChatTileStartupHandoffHooks,
} from "./chat-tile-startup-handoff-test-support";
import {
  advisory,
  chat,
  start,
  started,
  success,
  touch,
  wait,
} from "./chat-sign-in-test-support";

installChatTileStartupHandoffHooks();

it.each(["starting", "waiting"])(
  "keeps the form through a probe while %s",
  async (phase) => {
    const launch = Promise.withResolvers<typeof started>();
    const timeout = Promise.withResolvers<ProvidersAwaitLoginResponse>();
    start.mockReturnValueOnce(launch.promise);
    wait.mockReturnValueOnce(timeout.promise);
    const list = chat(false, "devin");
    const press = await screen.findByRole("button", { name: "Sign in" });
    vi.useFakeTimers();
    try {
      fireEvent.click(press);
      if (phase === "starting") {
        list("unchecked");
        list("signed-out");
      }
      await act(() => {
        launch.resolve(started);
        return launch.promise.then(() => undefined);
      });
      expect(wait).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(24000));
      list("unchecked");
      list("unknown");
      expect(screen.getByRole("button", { name: "Cancel" })).toBeDefined();
      list("signed-out");
      await act(() => vi.advanceTimersByTimeAsync(576000));
      expect(touch).toHaveBeenCalledTimes(11);
      await act(() => {
        timeout.resolve({
          state: null,
          installation: null,
          existingProfileId: null,
          codeRejected: false,
          refusal: { reason: "Authentication timed out", actionUrl: null },
        });
        return timeout.promise.then(() => undefined);
      });
      list("unchecked");
      expect(screen.getByText("Authentication timed out")).toBeDefined();
      const offer = phase === "starting" ? "fallback-return" : "rate-limit";
      if (offer === "fallback-return") list("switch-back");
      else {
        advisory.mockReturnValue({});
        list("unchecked");
      }
      expect(screen.getByText(offer)).toBeDefined();
      advisory.mockReturnValue(null);
      list("unchecked");
      expect(screen.queryByText("Authentication timed out")).toBeNull();
      expect(start).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(["provider", "account", "computer"])(
  "ends an open attempt on a change of %s",
  async (change) => {
    const list = chat(false, "devin");
    const result = Promise.withResolvers<ProvidersAwaitLoginResponse>();
    wait.mockReturnValueOnce(result.promise);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await screen.findByRole("button", { name: "Cancel" });
    list("unchecked");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDefined();
    if (change === "provider") {
      switchToCodex();
    } else if (change === "account") {
      const { useAuthStore } = await import("@/stores/auth/auth-store");
      act(() =>
        useAuthStore.setState({
          profile: {
            userId: "other",
            userName: "Other",
            email: "other@example.com",
          },
        }),
      );
    } else {
      const original = answers.tabHostId;
      answers.tabHostId = "other";
      list("unchecked");
      answers.tabHostId = original;
    }
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  },
);

function switchToCodex() {
  const toolbar = answers.submit?.toolbarStore;
  if (!toolbar) throw new Error("Missing chat toolbar");
  act(() =>
    toolbar.getState().applyComposerSelection({
      selection: {
        ...toolbar.getState().selection,
        harnessId: "codex",
        modelSlug: "gpt-6.1-sol",
      },
      reasoning: "",
      serviceTier: "",
    }),
  );
  expect(toolbar.getState().selection.harnessId).toBe("codex");
}

it.each(["directly", "after unchecked"])(
  "ends the original wait on switching to signed-out Codex %s",
  async (when) => {
    const list = chat(true, "devin");
    wait.mockReturnValueOnce(
      Promise.withResolvers<ProvidersAwaitLoginResponse>().promise,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await screen.findByRole("button", { name: "Cancel" });
    const signal = wait.mock.calls[0][2].signal;
    expect(signal.aborted).toBe(false);
    vi.useFakeTimers();
    try {
      if (when === "after unchecked") list("unchecked");
      touch.mockClear();
      switchToCodex();
      await act(() => vi.advanceTimersByTimeAsync(60000));
      expect(signal.aborted).toBe(true);
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      expect(screen.getByRole("button", { name: "Sign in" })).toBeDefined();
      expect(touch).not.toHaveBeenCalled();
      expect(start).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("lets an advisory replace the retry after a wait ends without a verdict", async () => {
  const list = chat(false, "devin");
  const result = Promise.withResolvers<ProvidersAwaitLoginResponse>();
  wait.mockReturnValueOnce(result.promise);
  fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
  await screen.findByRole("button", { name: "Cancel" });
  advisory.mockReturnValue({});
  list("unchecked");
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDefined();
  await act(() => {
    result.resolve({
      state: null,
      installation: null,
      existingProfileId: null,
      codeRejected: false,
      refusal: null,
    });
    return result.promise.then(() => undefined);
  });
  expect(screen.getByText("rate-limit")).toBeDefined();
  expect(success).not.toHaveBeenCalled();
});
