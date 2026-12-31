import {
  answerHost,
  CODEX_READY,
  createChatCalls,
  mocks,
  mountDroppableStripWithClient,
  notifyAnswerListeners,
  PERSONAL_ENVIRONMENT_ID,
  replaceSameUserSessionFamily,
  SANDBOX_HOST,
  seed,
  SEEDED,
  SEND_ID,
  SURFACE,
} from "./pending-sandbox-send-fixture";
import { createAppQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  observeHostRegistration,
  useSetupAfter,
} from "@/hooks/sandboxes/use-sandbox-setup-held";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { act, render } from "@testing-library/react";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, onTestFinished, vi } from "vitest";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { ProvidersChangedStreamMount } from "@/providers/providers-changed-stream-mount";
import { providersMutationKeys, hostQueryKeys } from "@/lib/query-keys";
import * as timing from "@/lib/sandboxes/sandbox-delivery-timing";
import { pinProfile } from "@/components/providers/__tests__/profile-pin-fixtures";
import {
  PICKED_SETTINGS,
  providerRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";

const wire = vi.hoisted(() => ({
  stream: { hostId: "sandbox" },
  open: vi.fn<() => void>(),
  changed: vi.fn<() => void>(),
  close: vi.fn<() => void>(),
  runner: vi.fn(),
}));

// The test controls the two transitions normally made by the setup runner.
// The pending driver, account choice, provider events and claim are mounted.
vi.mock("@/components/composer/use-staged-sandbox-send", async (original) => ({
  ...(await original<
    typeof import("@/components/composer/use-staged-sandbox-send")
  >()),
  useStagedSandboxRunner: () => wire.runner,
}));
vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => null,
}));
vi.mock("@/lib/host/stream-runtime-context", async (original) => ({
  ...(await original<typeof import("@/lib/host/stream-runtime-context")>()),
  useWsStreamClient: () => wire.stream,
  useStreamHostId: () => SANDBOX_HOST,
  useStreamMethodSupport: () => "supported",
}));
vi.mock(
  "@traycer-clients/shared/host-transport/providers-changed-stream-client",
  () => ({
    ProvidersChangedStreamClient: class {
      constructor(options: {
        onChanged: (provider: "codex") => void;
        onConnectionStatus: (status: "open" | "closed", reason: null) => void;
      }) {
        wire.open.mockImplementation(() =>
          options.onConnectionStatus("open", null),
        );
        wire.changed.mockImplementation(() => options.onChanged("codex"));
        wire.close.mockImplementation(() =>
          options.onConnectionStatus("closed", null),
        );
      }
      close() {}
    },
  }),
);

const account = {
  ...providerRow("codex", { status: "installed" }),
  auth: {
    status: "authenticated" as const,
    badgeText: null,
    label: null,
    detail: null,
  },
};
const list = {
  providers: [account],
  profileRecordsEnvironmentId: PERSONAL_ENVIRONMENT_ID,
  native: null,
};
const tick = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

function sendFor(scenario: string) {
  if (scenario === "fixed account") return {};
  if (scenario === "named" || scenario === "missing login")
    return {
      accountFollowsDefault: true as const,
      settings: { ...PICKED_SETTINGS, profileId: "work" },
    };
  return { accountFollowsDefault: true as const };
}

async function start(scenario: string) {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  const start = Date.now();
  const now = () => Date.now() - start;
  const prepare: number[] = [];
  const dispatch: number[] = [];
  const full: number[] = [];
  const privateReads: number[] = [];
  const result = Promise.withResolvers<typeof list>();
  const mark = timing.markSandboxDelivery;
  vi.spyOn(timing, "markSandboxDelivery").mockImplementation((id, event) => {
    if (event === "prepare") prepare.push(now());
    mark(id, event);
  });
  const push = mocks.createChatCalls.push.bind(mocks.createChatCalls);
  vi.spyOn(mocks.createChatCalls, "push").mockImplementation((...calls) => {
    dispatch.push(now());
    return push(...calls);
  });
  // The ordinary observer gives the full answer 600 ms after handoff.
  const read = mocks.providerReads.push.bind(mocks.providerReads);
  vi.spyOn(mocks.providerReads, "push").mockImplementation((...hosts) => {
    if (!full.length) full.push(now());
    return read(...hosts);
  });
  mocks.privateList.mockImplementation(() => {
    privateReads.push(now());
    return result.promise;
  });
  recordNegotiatedHostManifest(SANDBOX_HOST, {
    "epic.createChat": { major: 1, minor: 2 },
    "agent.gui.listHarnesses": { major: 1, minor: 0 },
    ...(scenario === "no negotiation"
      ? {}
      : { "providers.list": { major: 10, minor: 20 } }),
  });
  answerHost(SANDBOX_HOST, { harnesses: CODEX_READY.harnesses });
  seed({
    ...SEEDED,
    phase: "creating",
    send: sendFor(scenario),
  });
  mocks.settingsReady = false;
  const { client } = mountDroppableStripWithClient(createAppQueryClient());
  if (scenario === "already stale") {
    const scope = hostQueryKeys.methodScope(SANDBOX_HOST, "providers.list");
    client
      .getQueryCache()
      .build(client, { queryKey: [...scope, { native: null }] });
    await client.invalidateQueries({ queryKey: scope });
  }
  render(
    <QueryClientProvider client={client}>
      <ProvidersChangedStreamMount />
    </QueryClientProvider>,
  );
  const report = useStagedSandboxStore.getState().report;
  await tick(100);
  act(() => report(SURFACE, { step: "applying", stepAt: Date.now() }));
  if (scenario !== "no stream") act(() => wire.open());
  await tick(300);
  return { prepare, dispatch, privateReads, full, result, client, report };
}

interface EarlyResult {
  readonly result: PromiseWithResolvers<typeof list>;
  readonly privateReads: readonly number[];
}

function answerEarly(scenario: string, { result, privateReads }: EarlyResult) {
  if (scenario === "late" || scenario === "overtaken") return;
  if (scenario === "failed") {
    if (privateReads.length) result.reject(new Error("early read failed"));
    return;
  }
  if (scenario === "other environment")
    return result.resolve({
      ...list,
      profileRecordsEnvironmentId: "elsewhere",
    });
  const row = { ...account };
  if (scenario === "named")
    row.profiles = [
      pinProfile({
        profileId: "work",
        label: "Work",
        kind: "managed",
        enabled: true,
        authStatus: "authenticated",
        aliases: [],
        personNotice: null,
        terminalOnThisComputer: false,
        otherNames: [],
      }),
    ];
  if (scenario === "install")
    row.managedInstallState = { status: "downloading", percent: 50 };
  if (scenario === "disabled") row.enabled = false;
  if (scenario === "unconfirmed") row.authPending = true;
  result.resolve({ ...list, providers: [row] });
}

async function changeProvider(scenario: string, client: QueryClient) {
  const scope = hostQueryKeys.methodScope(SANDBOX_HOST, "providers.list");
  if (scenario === "registration")
    act(() => {
      const entry = mocks.findById(SANDBOX_HOST);
      if (!entry) throw new Error("missing registration");
      observeHostRegistration(SANDBOX_HOST, null);
      observeHostRegistration(SANDBOX_HOST, entry);
    });
  if (scenario === "install mutation")
    await act(async () => {
      const install = client.getMutationCache().build(client, {
        mutationKey: providersMutationKeys.installPackVersion(),
        mutationFn: () => Promise.resolve(),
      });
      await install.execute(undefined);
    });
  if (scenario === "newer account list")
    act(() => {
      client.setQueryData([...scope, { native: null }], {
        ...list,
        providers: [],
      });
    });
}
async function changeWhileApplying(scenario: string, client: QueryClient) {
  const report = useStagedSandboxStore.getState().report;
  const scope = hostQueryKeys.methodScope(SANDBOX_HOST, "providers.list");
  if (scenario === "provider event") act(() => wire.changed());
  if (scenario === "stream gap")
    act(() => {
      wire.close();
      wire.open();
    });
  if (scenario === "invalidated" || scenario === "already stale")
    await act(async () => {
      // Mirror the mounted full observer's empty entry in the fake query hook.
      client
        .getQueryCache()
        .build(client, { queryKey: [...scope, { native: null }] });
      await client.invalidateQueries({ queryKey: scope });
    });
  await changeProvider(scenario, client);
  if (scenario === "new setup")
    act(() => {
      const rows = new Map(useSetupAfter.getState());
      const previous = rows.get(SANDBOX_HOST);
      if (!previous) throw new Error("missing setup");
      rows.set(SANDBOX_HOST, { ...previous, proof: new WeakSet() });
      useSetupAfter.setState(rows, true);
    });
  if (scenario === "new choice")
    act(() => {
      const previous =
        useComposerHarnessMemoryStore.getState().lastExplicitProfileByHarness;
      useComposerHarnessMemoryStore.setState({
        lastExplicitProfileByHarness: { ...previous, codex: null },
      });
      useComposerHarnessMemoryStore.setState({
        lastExplicitProfileByHarness: previous,
      });
    });
  if (scenario === "sign-out")
    act(() => useAuthStore.getState().setSignedOut());
  if (scenario === "new session")
    replaceSameUserSessionFamily("another-session");
  if (scenario === "retarget") {
    act(() => report(SURFACE, { createdHostId: "other-host" }));
    act(() => report(SURFACE, { createdHostId: SANDBOX_HOST }));
  }
  if (scenario === "Cancel")
    act(() => usePendingSandboxSendStore.getState().remove(SEND_ID));
  if (scenario === "retry") {
    act(() =>
      report(SURFACE, { failure: { kind: "timed-out", step: "booting" } }),
    );
    act(() => report(SURFACE, { failure: null }));
  }
}

// Measured on 714b70eb before the private read. A handoff at 1,000 ms
// enables the ordinary query. Its answer at 1,600 ms releases both steps.
function expectedTime(scenario: string) {
  if (scenario === "ready" || scenario === "named") return 1000;
  if (scenario === "settings later") return 1200;
  return 1600;
}

it.each([
  "ready",
  "named",
  "missing login",
  "settings later",
  "install",
  "disabled",
  "unconfirmed",
  "no stream",
  "no negotiation",
  "fixed account",
  "new setup",
  "registration",
  "install mutation",
  "newer account list",
  "overtaken",
  "new choice",
  "new session",
  "provider event",
  "stream gap",
  "invalidated",
  "already stale",
  "sign-out",
  "retarget",
  "Cancel",
  "retry",
  "other environment",
  "failed",
  "late",
] as const)(
  "keeps the first provider answer private through %s",
  async (scenario) => {
    const run = await start(scenario);
    const { prepare, dispatch, privateReads, full, result, client, report } =
      run;
    answerEarly(scenario, run);
    await tick(100);
    const scope = hostQueryKeys.methodScope(SANDBOX_HOST, "providers.list");
    expect(
      client
        .getQueriesData({ queryKey: scope })
        .every(([, data]) => data === undefined),
    ).toBe(true);
    expect(full).toEqual([]);
    await changeWhileApplying(scenario, client);
    if (scenario === "overtaken") {
      // A later read can report a disabled provider before the private
      // request finishes. This is an ordinary fetch, not a manual write.
      await act(async () => {
        await client.fetchQuery({
          queryKey: [...scope, { native: null, onlyProvider: "codex" }],
          queryFn: () =>
            Promise.resolve({
              ...list,
              providers: [{ ...account, enabled: false }],
            }),
        });
        result.resolve(list);
      });
    }
    await tick(500);
    expect(prepare).toEqual([]);
    const cancelled = scenario === "Cancel" || scenario === "sign-out";
    if (!cancelled) {
      act(() => {
        mocks.settingsReady = scenario !== "settings later";
        notifyAnswerListeners();
        report(SURFACE, { phase: "handoff", step: "delivering" });
      });
    }
    await tick(100);
    result.resolve(list);
    await tick(100);
    if (scenario === "settings later") {
      mocks.settingsReady = true;
      notifyAnswerListeners();
    }
    await tick(400);
    answerHost(SANDBOX_HOST, {
      harnesses: CODEX_READY.harnesses,
      providers: [account],
    });
    await tick(1000);

    const expected = cancelled ? [] : [expectedTime(scenario)];
    expect(prepare).toEqual(expected);
    expect(dispatch).toEqual(expected);
    expect(createChatCalls()).toHaveLength(expected.length);
    if (scenario === "named") {
      const { input } = createChatCalls()[0];
      expect(input.settings?.profileId).toBe("work");
      expect(input.initialMessage?.settings.profileId).toBe("work");
    }
    expect(full).toEqual(cancelled ? [] : [1000]);
    if (["no stream", "no negotiation", "fixed account"].includes(scenario)) {
      expect(privateReads).toEqual([]);
      return;
    }
    expect(privateReads).toEqual([100]);
    expect(mocks.privateList).toHaveBeenCalledExactlyOnceWith(SANDBOX_HOST, {
      native: null,
      expectedEnvironmentId: PERSONAL_ENVIRONMENT_ID,
    });
  },
);
