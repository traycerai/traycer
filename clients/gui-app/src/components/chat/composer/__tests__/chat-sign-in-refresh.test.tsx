import {
  chatRunSettings,
  pendingReturn,
} from "@/components/chat/fallback/__tests__/fallback-fixtures";
import * as selection from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { providersListQueryKey } from "@/lib/query-keys";
import {
  providersAwaitLoginResponseSchema,
  type ProvidersListResponse,
  type ProvidersAwaitLoginResponse,
} from "@traycer/protocol/host/provider-schemas";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  answers,
  harnessRow,
  installChatTileStartupHandoffHooks,
  providerRow,
  queryClient,
  setCommittedSettings,
  TILE,
  tileUi,
} from "./chat-tile-startup-handoff-test-support";

vi.doUnmock("../provider-reauth-banner");
vi.doMock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ fileDrops: {} }),
  useRunnerHostOrNull: () => null,
}));
vi.doMock("@/hooks/providers/use-providers-cancel-login-mutation", () => ({
  useProvidersCancelLogin: () => ({ mutateAsync: () => Promise.resolve() }),
}));
const advisory = vi.fn<() => object | null>();
vi.doMock(
  "@/components/chat/fallback/use-settled-routing-card-offers-switch",
  () => ({ useComposerRateLimitAdvisory: advisory }),
);
vi.doMock("@/components/chat/fallback/chat-composer-fallback-banners", () => ({
  ChatComposerFallbackBanners: ({
    topBannerKind,
  }: {
    topBannerKind: string;
  }) => <span>{topBannerKind}</span>,
}));
vi.doMock(
  "@/components/epic-canvas/canvas/tab-body-selected-context",
  () => selection,
);
vi.doMock("@/hooks/providers/use-tab-providers-list-query", () => ({
  useTabProvidersList: () => {
    const queryKey = providersListQueryKey(answers.tabHostId);
    const entry = queryClient.getQueryCache().find({ queryKey, exact: true });
    return {
      entryHash: entry?.queryHash,
      data: entry?.state.data,
      dataUpdatedAt: entry?.state.dataUpdatedAt,
      isEnabled: true,
    };
  },
}));
vi.doMock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => false,
  useHostMethodSupport: () => false,
  useHostMethodSchemaVersion: () => null,
  readHostMethodSchemaVersion: () => null,
}));
vi.doMock("@/lib/host/runtime", async () => ({
  ...(await vi.importActual<typeof import("@/lib/host/runtime")>(
    "@/lib/host/runtime",
  )),
  useHostBinding: () => ({ hostClient: {}, auth: null }),
}));
vi.doMock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: [
      {
        hostId: answers.tabHostId,
        kind: "local",
        transportDialability: "dialable",
      },
    ],
  }),
}));
const success = vi.fn();
vi.doMock("sonner", () => ({ toast: { success, error: vi.fn() } }));
const started = { started: true, url: null, userCode: null, profileId: null };
const start = vi.fn(() => Promise.resolve(started));
const touch = vi.fn();
const wait =
  vi.fn<
    (
      method: string,
      params: object,
      options: { signal: AbortSignal },
    ) => Promise<ProvidersAwaitLoginResponse>
  >();
const client = {
  getActiveHostId: () => answers.tabHostId,
  getRequestContext: () => null,
  onChange: () => () => undefined,
  requestWithOptions: wait,
};
vi.doMock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => client,
}));
vi.doMock("@/hooks/providers/use-providers-start-login-mutation", () => ({
  useProvidersStartLogin: () => ({ mutateAsync: start }),
}));
vi.doMock("@/hooks/providers/use-providers-touch-login-mutation", () => ({
  useProvidersTouchLogin: () => ({ mutate: touch, reset: vi.fn() }),
}));
vi.doMock("@/hooks/providers/use-providers-login-ownership", () => ({
  useProvidersLoginOwnership: () => true,
}));
installChatTileStartupHandoffHooks();

function chat(
  initial: "signed-out" | "signed-in",
  codexSignedOut: boolean,
  harness: "devin" | "claude",
) {
  const provider = harness === "claude" ? "claude-code" : "devin";
  queryClient.clear();
  vi.clearAllMocks();
  advisory.mockReturnValue(null);
  answers.harnesses = [harnessRow(harness, {}), harnessRow("codex", {})];
  const current = chatRunSettings({
    harnessId: harness,
    model: harness === "claude" ? "claude-sonnet-4-6" : "swe-2-high",
    profileId: null,
  });
  setCommittedSettings(current);
  const base = providerRow(provider, null);
  let updatedAt = Date.now();
  function publish(
    status: "signed-out" | "signed-in" | "unchecked" | "unknown" | "configured",
  ) {
    const signedOut = status === "signed-out";
    const row: ProvidersListResponse["providers"][number] = {
      ...base,
      authPending: status === "unchecked",
      auth: {
        ...base.auth,
        status: (
          {
            "signed-out": "unauthenticated",
            "signed-in": "authenticated",
            unchecked: "unknown",
            unknown: "unknown",
            configured: "configured",
          } as const
        )[status],
      },
      ...(status === "unknown"
        ? {}
        : {
            localSignIn: {
              status: status === "configured" ? "unchecked" : status,
              needsSignIn: signedOut,
            },
          }),
      candidates: [
        {
          kind: "bundled",
          path: "/bin/" + harness,
          version: "1",
          available: true,
          versionPending: false,
        },
      ],
      loginCapability: {
        oauthArgs: harness === "devin" ? ["acp"] : ["auth", "login"],
        token: null,
        codePaste: null,
        terminalLogin: null,
        remoteSafe: null,
        selfOpensBrowser: harness === "devin" ? {} : null,
      },
    };
    const codex: ProvidersListResponse["providers"][number] = codexSignedOut
      ? {
          ...providerRow("codex", null),
          candidates: row.candidates,
          auth: { ...base.auth, status: "unauthenticated" },
          authPending: false,
          localSignIn: { status: "signed-out", needsSignIn: true },
          loginCapability: {
            oauthArgs: ["login", "--device-auth"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        }
      : { ...providerRow("codex", null), authPending: true };
    answers.providers = [row, codex];
    queryClient.setQueryData(
      providersListQueryKey(answers.tabHostId),
      { providers: answers.providers, native: null },
      { updatedAt: ++updatedAt },
    );
  }
  function tree(selected: boolean, switchBack: boolean) {
    const options = switchBack
      ? {
          providerFallback: {
            pending: undefined,
            pendingReturn: pendingReturn({
              preferredTuple: chatRunSettings({
                harnessId: "codex",
                model: "gpt-6.1-sol",
                profileId: null,
              }),
              fallbackTuple: current,
              queuedItemsMoving: 0,
              traversalId: "switch-back",
              revision: 1,
            }),
          },
        }
      : undefined;
    return (
      <selection.TabBodySelectedContext value={selected}>
        {tileUi(TILE, true, options)}
      </selection.TabBodySelectedContext>
    );
  }
  publish(initial);
  const view = render(tree(true, false));
  return (status: Parameters<typeof publish>[0] | boolean | "switch-back") => {
    if (typeof status !== "boolean" && status !== "switch-back")
      publish(status);
    view.rerender(tree(status !== false, status === "switch-back"));
  };
}

it.each(["starting", "waiting"])(
  "keeps the form through a probe while %s",
  async (phase) => {
    const launch = Promise.withResolvers<typeof started>();
    const timeout = Promise.withResolvers<ProvidersAwaitLoginResponse>();
    start.mockReturnValueOnce(launch.promise);
    wait.mockReturnValueOnce(timeout.promise);
    const list = chat("signed-out", false, "devin");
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

it("announces recovery when the list confirms it before the wait answers", async () => {
  const result = Promise.withResolvers<ProvidersAwaitLoginResponse>();
  wait.mockReturnValueOnce(result.promise);
  const list = chat("signed-out", false, "devin");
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

it("keeps a healthy chat clear while checking", async () => {
  const list = chat("signed-in", false, "devin");
  await screen.findByRole("textbox");
  list("unchecked");
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
});

it.each(["provider", "account", "computer"])(
  "ends an open attempt on a change of %s",
  async (change) => {
    const list = chat("signed-out", false, "devin");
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
    const list = chat("signed-out", false, harness);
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
  const list = chat("signed-out", false, "devin");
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
  const list = chat("signed-out", false, "devin");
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

it("follows the list when nobody pressed Sign in", async () => {
  const list = chat("signed-out", false, "devin");
  await screen.findByRole("button", { name: "Sign in" });
  list("unchecked");
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
});

it.each(["directly", "after unchecked"])(
  "ends the original wait on switching to signed-out Codex %s",
  async (when) => {
    const list = chat("signed-out", true, "devin");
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

it.each(["Cancel", "leaving the tab"])(
  "closes an unchecked attempt on %s",
  async (action) => {
    const list = chat("signed-out", false, "devin");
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

it.each(["devin", "claude"] as const)(
  "does not rearm %s from the same cached sign-out on tab return",
  async (harness) => {
    const list = chat("signed-out", false, harness);
    const result = Promise.withResolvers<ProvidersAwaitLoginResponse>();
    wait.mockReturnValueOnce(result.promise);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await screen.findByRole("button", { name: "Cancel" });
    await act(() => {
      result.resolve(approved(harness === "devin" ? "devin" : "claude-code"));
      return result.promise.then(() => undefined);
    });
    expect(success).toHaveBeenCalledTimes(1);
    list(false);
    list(true);
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDefined();
    list("signed-in");
    expect(success).toHaveBeenCalledTimes(1);
    list("signed-out");
    list("signed-in");
    expect(success).toHaveBeenCalledTimes(2);
  },
);

it.each(["devin", "claude"] as const)(
  "allows a fresh %s press to rearm the notice on a cached sign-out",
  async (harness) => {
    const list = chat("signed-out", false, harness);
    const answer = approved(harness === "devin" ? "devin" : "claude-code");
    for (const count of [1, 2]) {
      const press = await screen.findByRole("button", { name: "Sign in" });
      const result = Promise.withResolvers<ProvidersAwaitLoginResponse>();
      wait.mockReturnValueOnce(result.promise);
      fireEvent.click(press);
      await screen.findByRole("button", { name: "Cancel" });
      await act(() => {
        result.resolve(answer);
        return result.promise.then(() => undefined);
      });
      expect(success).toHaveBeenCalledTimes(count);
    }
    list("signed-in");
    expect(success).toHaveBeenCalledTimes(2);
  },
);

it("lets an advisory replace the retry after a wait ends without a verdict", async () => {
  const list = chat("signed-out", false, "devin");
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
