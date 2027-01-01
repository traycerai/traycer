import { act, fireEvent, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  providersAwaitLoginResponseSchema,
  type ProvidersAwaitLoginResponse,
} from "@traycer/protocol/host/provider-schemas";
import {
  answers,
  installChatTileStartupHandoffHooks,
  providerRow,
  queryClient,
} from "./chat-tile-startup-handoff-test-support";
import { chat, start, success, wait } from "./chat-sign-in-test-support";

installChatTileStartupHandoffHooks();

it("announces recovery when the list confirms it before the wait answers", async () => {
  const result = Promise.withResolvers<ProvidersAwaitLoginResponse>();
  wait.mockReturnValueOnce(result.promise);
  const list = chat(false, "devin");
  fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
  await screen.findByRole("button", { name: "Cancel" });
  list("unchecked");
  list("signed-in");
  expect(success).toHaveBeenCalledWith("Devin reconnected");
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  list("unchecked");
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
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
  expect(success).toHaveBeenCalledTimes(1);
});

function approved(provider: "devin" | "claude-code") {
  const base = providerRow(provider, null);
  const { candidates } = answers.providers[0];
  return providersAwaitLoginResponseSchema.parse({
    state: {
      ...base,
      candidates,
      auth: { ...base.auth, status: "authenticated" },
    },
    existingProfileId: null,
    codeRejected: false,
    refusal: null,
    signInRecordingEnded: null,
  });
}

it.each(["devin", "claude"] as const)(
  "announces %s approval once across tab selection and a configured list",
  async (harness) => {
    const result = Promise.withResolvers<ProvidersAwaitLoginResponse>();
    wait.mockReturnValueOnce(result.promise);
    const list = chat(false, harness);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await screen.findByRole("button", { name: "Cancel" });
    list("unchecked");
    list("configured");
    expect(success).not.toHaveBeenCalled();
    await act(() => {
      result.resolve(approved(harness === "devin" ? "devin" : "claude-code"));
      return result.promise.then(() => undefined);
    });
    list("configured");
    expect(screen.queryByRole("button", { name: /Sign in/ })).toBeNull();
    expect(success).toHaveBeenCalledWith(
      harness === "devin" ? "Devin reconnected" : "Claude Code reconnected",
    );
    list(false);
    list(true);
    expect(screen.queryByRole("button", { name: /Sign in/ })).toBeNull();
    list("signed-in");
    expect(success).toHaveBeenCalledTimes(1);
  },
);

function holdListRefresh() {
  const refreshing = vi.fn();
  const finish = Promise.withResolvers<void>();
  const invalidate = queryClient.invalidateQueries.bind(queryClient);
  const spy = vi
    .spyOn(queryClient, "invalidateQueries")
    .mockImplementation((filters, options) => {
      if (filters?.queryKey?.includes("providers.list")) {
        refreshing();
        return finish.promise;
      }
      return invalidate(filters, options);
    });
  return { refreshing, finish, spy };
}

it("keeps switch-back available after Cancel during the previous wait's list refresh", async () => {
  const result = Promise.withResolvers<ProvidersAwaitLoginResponse>();
  wait.mockReturnValueOnce(result.promise);
  const list = chat(false, "devin");
  fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
  const cancel = await screen.findByRole("button", { name: "Cancel" });
  const { refreshing, finish, spy } = holdListRefresh();
  try {
    await act(() => {
      result.resolve(approved("devin"));
      return result.promise.then(() => undefined);
    });
    expect(refreshing).toHaveBeenCalled();
    fireEvent.click(cancel);
    const retry = screen.getByRole<HTMLButtonElement>("button", {
      name: "Sign in",
    });
    expect(retry.disabled).toBe(true);
    fireEvent.click(retry);
    expect(start).toHaveBeenCalledTimes(1);
    list("unchecked");
    list("switch-back");
    expect(screen.getByText("fallback-return")).toBeDefined();
  } finally {
    finish.resolve();
    spy.mockRestore();
  }
});

it("honors a newer sign-out during the refresh after approval", async () => {
  const result = Promise.withResolvers<ProvidersAwaitLoginResponse>();
  wait.mockReturnValueOnce(result.promise);
  const list = chat(false, "devin");
  fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
  await screen.findByRole("button", { name: "Cancel" });
  list("unchecked");
  const { refreshing, finish, spy } = holdListRefresh();
  try {
    await act(() => {
      result.resolve(approved("devin"));
      return result.promise.then(() => undefined);
    });
    expect(refreshing).toHaveBeenCalled();
    list("signed-out");
    await act(() => {
      finish.resolve();
      return finish.promise;
    });
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDefined();
    expect(success).toHaveBeenCalledTimes(1);
    list("unchecked");
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  } finally {
    finish.resolve();
    spy.mockRestore();
  }
});

it.each(["Cancel", "leaving the tab"])(
  "closes an unchecked attempt on %s",
  async (action) => {
    const list = chat(false, "devin");
    wait.mockReturnValueOnce(
      Promise.withResolvers<ProvidersAwaitLoginResponse>().promise,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    const cancel = await screen.findByRole("button", { name: "Cancel" });
    list("unchecked");
    if (action === "Cancel") fireEvent.click(cancel);
    else {
      const aborted = Promise.withResolvers<void>();
      wait.mock.calls[0][2].signal.addEventListener(
        "abort",
        () => aborted.resolve(),
        { once: true },
      );
      list(false);
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      await aborted.promise;
      list(true);
    }
    expect(wait.mock.calls[0][2].signal.aborted).toBe(true);
    expect(screen.queryByRole("button", { name: /Sign in|Cancel/ })).toBeNull();
    expect(success).not.toHaveBeenCalled();
    list("signed-out");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDefined();
  },
);
