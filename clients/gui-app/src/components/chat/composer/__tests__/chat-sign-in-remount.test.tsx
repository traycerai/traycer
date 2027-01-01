import { QueryClientProvider } from "@tanstack/react-query";
import type {
  ProvidersListResponse,
  ProvidersAwaitLoginResponse,
} from "@traycer/protocol/host/provider-schemas";
import {
  answers,
  harnessRow,
  installChatTileStartupHandoffHooks,
  providerRow,
  setCommittedSettings,
  TILE,
  Surfaces,
  TileContext,
  TooltipProvider,
  surfaceProps,
  queryClient,
} from "./chat-tile-startup-handoff-test-support";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.doUnmock("../provider-reauth-banner");
vi.doMock("@/hooks/host/use-host-supports-method", async () => ({
  ...(await vi.importActual<
    typeof import("@/hooks/host/use-host-supports-method")
  >("@/hooks/host/use-host-supports-method")),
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
const opened = vi.fn();
const reconnected = vi.fn();
vi.doMock("@/lib/links/open-link", async () => ({
  ...(await vi.importActual<typeof import("@/lib/links/open-link")>(
    "@/lib/links/open-link",
  )),
  useOpenLink: () => opened,
}));
vi.doMock("sonner", async () => ({
  ...(await vi.importActual<typeof import("sonner")>("sonner")),
  toast: { success: reconnected, error: vi.fn() },
}));
const start = vi.fn<
  (request: { providerId: string; holderId: string | null }) => Promise<{
    started: true;
    url: string | null;
    userCode: string | null;
    profileId: null;
  }>
>(({ providerId }) =>
  Promise.resolve({
    started: true,
    url: providerId === "codex" ? "https://auth.openai.com/codex/device" : null,
    userCode: providerId === "codex" ? "ABCD-EFGH" : null,
    profileId: null,
  }),
);
const touch = vi.fn();
const cancel = vi.fn(() => Promise.resolve());
vi.doMock("@/hooks/providers/use-providers-cancel-login-mutation", () => ({
  useProvidersCancelLogin: () => ({
    mutateAsync: cancel,
    reset: vi.fn(),
    isPending: false,
  }),
}));
const observe =
  vi.fn<
    (
      method: string,
      request: unknown,
      options: { signal: AbortSignal },
    ) => Promise<ProvidersAwaitLoginResponse>
  >();
const client = {
  getActiveHostId: () => answers.tabHostId,
  getRequestContext: () => null,
  onChange: () => () => undefined,
  requestWithOptions: observe,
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

function mountChat(id: "devin" | "codex") {
  vi.clearAllMocks();
  answers.harnesses = [harnessRow("codex", {}), harnessRow("devin", {})];
  setCommittedSettings({
    ultracode: false,
    harnessId: id,
    model: id === "devin" ? "swe-2-high" : "gpt-6.1-sol",
    permissionMode: "supervised",
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  });
  const row = providerRow(id, null);
  const signedOut: ProvidersListResponse["providers"] = [
    {
      ...row,
      auth: { ...row.auth, status: "unauthenticated" },
      localSignIn: { status: "signed-out", needsSignIn: true },
      candidates: [
        {
          kind: "bundled",
          path: "/bin/" + id,
          version: "1",
          available: true,
          versionPending: false,
        },
      ],
      loginCapability: {
        oauthArgs: id === "devin" ? ["acp"] : ["login", "--device-auth"],
        token: null,
        codePaste: null,
        terminalLogin: null,
        remoteSafe: null,
        selfOpensBrowser: id === "devin" ? {} : null,
      },
    },
  ];
  answers.providers = signedOut;
  const checking: ProvidersListResponse["providers"] = signedOut.map((p) => ({
    ...p,
    authPending: true,
    auth: row.auth,
    localSignIn: { status: "unchecked", needsSignIn: false },
  }));
  let tab = TILE;
  function ui(running: boolean) {
    const props = surfaceProps(true, undefined);
    return (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>
          <TileContext value={tab}>
            <Surfaces
              {...props}
              viewTabId={tab.viewTabId}
              turn={{
                ...props.turn,
                activeTurnStatus: running ? "running" : null,
              }}
            />
          </TileContext>
        </TooltipProvider>
      </QueryClientProvider>
    );
  }
  const view = render(ui(false));
  function reopen() {
    view.rerender(null);
    tab = { ...TILE, viewTabId: "another-tab", tileInstanceId: "another-tile" };
    view.rerender(ui(false));
  }
  return { view, ui, signedOut, checking, reopen };
}

it("keeps a pending sign-in across a provider refresh", async () => {
  const { HostTransportFailureError } =
    await import("@traycer-clients/shared/host-transport/host-messenger");
  const first = Promise.withResolvers<ProvidersAwaitLoginResponse>();
  const second = Promise.withResolvers<ProvidersAwaitLoginResponse>();
  observe
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const { view, ui, signedOut, checking } = mountChat("devin");
  const press = await screen.findByRole("button", { name: "Sign in" });
  vi.useFakeTimers();
  try {
    await act(() => {
      fireEvent.click(press);
      return Promise.resolve();
    });
    const waiting = () => screen.queryByRole("button", { name: "Cancel" });
    expect(waiting()).not.toBeNull();
    expect(observe).toHaveBeenCalledTimes(1);
    const signal = observe.mock.calls[0][2].signal;
    view.rerender(ui(true));
    view.rerender(ui(false));
    expect(waiting()).not.toBeNull();
    expect(signal.aborted).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(24000));
    answers.providers = checking;
    view.rerender(ui(false));
    await act(() => vi.advanceTimersByTimeAsync(12000));
    expect(signal.aborted).toBe(false);
    expect(waiting()).not.toBeNull();
    view.rerender(null);
    await act(() => {
      view.rerender(ui(false));
      return Promise.resolve();
    });
    expect(waiting()).not.toBeNull();
    expect(signal.aborted).toBe(false);
    expect(observe).toHaveBeenCalledTimes(1);
    answers.providers = [...signedOut];
    view.rerender(ui(false));
    expect(waiting()).not.toBeNull();
    await act(() => {
      first.reject(
        new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "Connection ended",
          requestId: "wait",
          method: "providers.awaitLogin",
          fatalDetails: null,
        }),
      );
      return Promise.resolve();
    });
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(observe).toHaveBeenCalledTimes(2);
    expect(waiting()).not.toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(559000));
    expect(touch).toHaveBeenCalledTimes(11);
    await act(() => {
      second.resolve({
        state: null,
        installation: null,
        existingProfileId: null,
        codeRejected: false,
        refusal: { reason: "Authentication timed out", actionUrl: null },
      });
      return second.promise.then(() => undefined);
    });
    expect(screen.getByText("Authentication timed out")).toBeDefined();
    expect(start).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps one Codex page across a remount and reports the confirmed sign-in", async () => {
  const answer = Promise.withResolvers<ProvidersAwaitLoginResponse>();
  observe.mockReturnValueOnce(answer.promise);
  const { view, ui, signedOut, checking, reopen } = mountChat("codex");
  fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
  await screen.findByText("ABCD-EFGH");
  expect(opened).toHaveBeenCalledTimes(1);
  reopen();
  await screen.findByText("ABCD-EFGH");
  answers.providers = checking;
  view.rerender(ui(false));
  expect(screen.getByText("ABCD-EFGH")).toBeDefined();
  expect(opened).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledTimes(1);
  expect(observe).toHaveBeenCalledTimes(1);
  const approved: ProvidersListResponse["providers"][number] = {
    ...signedOut[0],
    auth: { ...signedOut[0].auth, status: "authenticated" },
    localSignIn: { status: "signed-in", needsSignIn: false },
  };
  answers.providers = [approved];
  view.rerender(ui(false));
  expect(reconnected).toHaveBeenCalledWith("Codex reconnected");
  expect(screen.queryByText("ABCD-EFGH")).toBeNull();
  await act(() => {
    answer.resolve({
      state: approved,
      codeRejected: false,
      refusal: null,
      installation: null,
      existingProfileId: null,
    });
    return answer.promise.then(() => undefined);
  });
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  expect(reconnected).toHaveBeenCalledTimes(1);
});

it("stops renewals when the chat closes and bounds its detached request", async () => {
  const answer = Promise.withResolvers<ProvidersAwaitLoginResponse>();
  observe.mockReturnValueOnce(answer.promise);
  const { view } = mountChat("devin");
  const press = await screen.findByRole("button", { name: "Sign in" });
  vi.useFakeTimers();
  try {
    await act(() => {
      fireEvent.click(press);
      return Promise.resolve();
    });
    const signal = observe.mock.calls[0][2].signal;
    view.unmount();
    await act(() => vi.advanceTimersByTimeAsync(180000));
    expect(touch).toHaveBeenCalledTimes(1);
    expect(signal.aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("cancels the original holder after reopening and drops the waiting row", async () => {
  const answer = Promise.withResolvers<ProvidersAwaitLoginResponse>();
  observe.mockReturnValueOnce(answer.promise);
  const { view, ui, checking, reopen } = mountChat("devin");
  fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
  await screen.findByRole("button", { name: "Cancel" });
  const holderId = start.mock.calls[0][0].holderId;
  expect(holderId).toEqual(expect.any(String));
  answers.providers = checking;
  reopen();
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  expect(cancel).toHaveBeenCalledWith({
    providerId: "devin",
    profileId: null,
    holderId,
  });
  expect(observe.mock.calls[0][2].signal.aborted).toBe(true);
  view.rerender(ui(false));
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  expect(start).toHaveBeenCalledTimes(1);
});

it.each(["provider", "account"])(
  "never shows another %s's wait",
  async (change) => {
    const answer = Promise.withResolvers<ProvidersAwaitLoginResponse>();
    observe.mockReturnValueOnce(answer.promise);
    const { view, ui, checking } = mountChat("codex");
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await screen.findByText("ABCD-EFGH");
    answers.providers = checking;
    view.rerender(ui(false));
    expect(screen.getByText("ABCD-EFGH")).toBeDefined();
    if (change === "provider") {
      const toolbar = answers.submit?.toolbarStore;
      if (!toolbar) throw new Error("Missing chat toolbar");
      act(() =>
        toolbar.getState().applyComposerSelection({
          selection: {
            ...toolbar.getState().selection,
            harnessId: "devin",
            modelSlug: "swe-2-high",
          },
          reasoning: "",
          serviceTier: "",
        }),
      );
      expect(toolbar.getState().selection.harnessId).toBe("devin");
    } else {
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
    }
    expect(screen.queryByText("ABCD-EFGH")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(start).toHaveBeenCalledTimes(1);
    await act(() => {
      answer.resolve({
        state: null,
        codeRejected: false,
        refusal: null,
        installation: null,
        existingProfileId: null,
      });
      return answer.promise.then(() => undefined);
    });
  },
);

it("still follows the list when nobody has pressed Sign in", async () => {
  const { view, ui, checking, signedOut } = mountChat("devin");
  await screen.findByRole("button", { name: "Sign in" });
  answers.providers = checking;
  view.rerender(ui(false));
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  answers.providers = signedOut;
  view.rerender(ui(false));
  expect(screen.getByRole("button", { name: "Sign in" })).toBeDefined();
  expect(start).not.toHaveBeenCalled();
});
