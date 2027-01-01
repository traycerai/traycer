import { QueryClientProvider } from "@tanstack/react-query";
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

function chat(initial: "signed-out" | "signed-in", codexSignedOut: boolean) {
  vi.clearAllMocks();
  answers.harnesses = [harnessRow("devin", {}), harnessRow("codex", {})];
  setCommittedSettings({
    ultracode: false,
    harnessId: "devin",
    model: "swe-2-high",
    permissionMode: "supervised",
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  });
  const base = providerRow("devin", null);
  function tree(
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
          path: "/bin/devin",
          version: "1",
          available: true,
          versionPending: false,
        },
      ],
      loginCapability: {
        oauthArgs: ["acp"],
        token: null,
        codePaste: null,
        terminalLogin: null,
        remoteSafe: null,
        selfOpensBrowser: {},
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
    return (
      <QueryClientProvider client={queryClient}>
        {tileUi(TILE, true, undefined)}
      </QueryClientProvider>
    );
  }
  const view = render(tree(initial));
  return (status: Parameters<typeof tree>[0]) => view.rerender(tree(status));
}

it.each(["starting", "waiting"])(
  "keeps the form through a probe while %s",
  async (phase) => {
    const launch = Promise.withResolvers<typeof started>();
    const timeout = Promise.withResolvers<ProvidersAwaitLoginResponse>();
    start.mockReturnValueOnce(launch.promise);
    wait.mockReturnValueOnce(timeout.promise);
    const list = chat("signed-out", false);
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
      expect(screen.getByText("Authentication timed out")).toBeDefined();
      expect(start).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("announces recovery when the list confirms it before the wait answers", async () => {
  const result = Promise.withResolvers<ProvidersAwaitLoginResponse>();
  wait.mockReturnValueOnce(result.promise);
  const list = chat("signed-out", false);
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
  const list = chat("signed-in", false);
  await screen.findByRole("textbox");
  list("unchecked");
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
});

it.each(["provider", "account", "computer"])(
  "forgets a sign-out on a change of %s",
  async (change) => {
    const list = chat("signed-out", false);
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

it.each(["unchecked", "signed-out"] as const)(
  "clears the sign-out once when the wait succeeds from %s and the list only says configured",
  async (before) => {
    const result = Promise.withResolvers<ProvidersAwaitLoginResponse>();
    wait.mockReturnValueOnce(result.promise);
    const list = chat("signed-out", false);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await screen.findByRole("button", { name: "Cancel" });
    list(before);
    expect(success).not.toHaveBeenCalled();
    const base = providerRow("devin", null);
    const answer = providersAwaitLoginResponseSchema.parse({
      state: { ...base, auth: { ...base.auth, status: "authenticated" } },
      existingProfileId: null,
      codeRejected: false,
      refusal: null,
      signInRecordingEnded: null,
    });
    await act(() => {
      result.resolve(answer);
      return result.promise.then(() => undefined);
    });
    list("configured");
    expect(screen.queryByRole("button", { name: /Sign in/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(success).toHaveBeenCalledWith("Devin reconnected");
    list("signed-in");
    expect(success).toHaveBeenCalledTimes(1);
  },
);

it.each(["directly", "after unchecked"])(
  "ends the original wait on switching to signed-out Codex %s",
  async (when) => {
    const list = chat("signed-out", true);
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
