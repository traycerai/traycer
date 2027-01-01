import { QueryClientProvider } from "@tanstack/react-query";
import type {
  ProvidersListResponse,
  ProvidersAwaitLoginResponse,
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
const wait = vi.fn<() => Promise<ProvidersAwaitLoginResponse>>();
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

function chat(initial: "signed-out" | "signed-in") {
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
  function tree(status: "signed-out" | "signed-in" | "unchecked" | "unknown") {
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
          } as const
        )[status],
      },
      ...(status === "unknown"
        ? {}
        : { localSignIn: { status, needsSignIn: signedOut } }),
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
    answers.providers = [
      row,
      { ...providerRow("codex", null), authPending: true },
    ];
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
    const list = chat("signed-out");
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
  const list = chat("signed-out");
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
  const list = chat("signed-in");
  await screen.findByRole("textbox");
  list("unchecked");
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
});

it.each(["provider", "account", "computer"])(
  "forgets a sign-out on a change of %s",
  async (change) => {
    const list = chat("signed-out");
    const result = Promise.withResolvers<ProvidersAwaitLoginResponse>();
    wait.mockReturnValueOnce(result.promise);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await screen.findByRole("button", { name: "Cancel" });
    list("unchecked");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDefined();
    if (change === "provider") {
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
