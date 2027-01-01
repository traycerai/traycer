import {
  chatRunSettings,
  pendingReturn,
} from "@/components/chat/fallback/__tests__/fallback-fixtures";
import * as selection from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { providersListQueryKey } from "@/lib/query-keys";
import {
  type ProvidersListResponse,
  type ProvidersAwaitLoginResponse,
} from "@traycer/protocol/host/provider-schemas";
import { render } from "@testing-library/react";
import { vi } from "vitest";
import {
  answers,
  harnessRow,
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
export const advisory = vi.fn<() => object | null>();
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
export const success = vi.fn();
vi.doMock("sonner", () => ({ toast: { success, error: vi.fn() } }));
export const started = {
  started: true,
  url: null,
  userCode: null,
  profileId: null,
};
export const start = vi.fn(() => Promise.resolve(started));
export const touch = vi.fn();
export const wait =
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

export function chat(codexSignedOut: boolean, harness: "devin" | "claude") {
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
  publish("signed-out");
  const view = render(tree(true, false));
  return (status: Parameters<typeof publish>[0] | boolean | "switch-back") => {
    if (typeof status !== "boolean" && status !== "switch-back")
      publish(status);
    view.rerender(tree(status !== false, status === "switch-back"));
  };
}
