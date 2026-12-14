import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
/**
 * `JudgeTab` and its real `autoJudge.set` write over a real `AuthService`: a
 * pick queued behind another is sent only on the sign-in it was pressed on.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  AutoJudgeBlocked,
  AutoJudgeEffective,
  AutoJudgeSelection,
  AutoJudgeSetRequest,
  AutoJudgeSetResponse,
} from "@traycer/protocol/host/auto-mode/contracts";
import { hostScopeFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
import { JudgeTab } from "@/components/settings/panels/permissions/judge-tab";
import {
  harness,
  judgeCatalog,
  model,
  profile,
  provider,
  resetModels,
  setModels,
} from "@/components/settings/panels/permissions/__tests__/judge-test-support";
import { TooltipProvider } from "@/components/ui/tooltip";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { toast } from "sonner";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";

// ---- host boundary --------------------------------------------------------

vi.mock("@/components/settings/host-scope/use-host-scope", () => {
  const useHostScope = () =>
    hostScopeFixture({ status: "following", hostId: "host-a" });
  return {
    useHostScope,
    usePersonalHostScope: useHostScope,
  };
});
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return { useHostOptions: () => hostOptionsFixture({ hosts: [] }) };
});
vi.mock(
  "@/components/settings/host-scope/use-scoped-host-binding",
  async () => {
    const { scopedHostBindingFixture } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    return {
      useScopedHostBinding: (scope: HostScope) =>
        scopedHostBindingFixture(scope),
    };
  },
);
vi.mock("@/hooks/host/use-host-capability-probe", () => ({
  useHostCapabilityProbe: (): void => undefined,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: (_hostId: string | null, method: string) =>
    method === "autoJudge.get" ? true : null,
  useHostSupportsMethod: (_hostId: string | null, method: string) =>
    method === "autoJudge.set",
  useHostMethodSchemaVersion: (_hostId: string | null, method: string) =>
    method === "autoJudge.get" || method === "autoJudge.set"
      ? { major: 1, minor: 3 }
      : { major: 9, minor: 1 },
}));
const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));

// The hooks under test save and read through the app-wide client, which would
// otherwise need a whole `<HostRuntimeProvider>`.
const hostClientMock = vi.hoisted(() =>
  vi.fn<() => HostClient<HostRpcRegistry> | null>(() => null),
);
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: (): HostClient<HostRpcRegistry> => {
      const client = hostClientMock();
      if (client === null) throw new Error("no fixture host client yet");
      return client;
    },
  };
});
// The catalog, the providers list and the host plumbing the REAL
// `HarnessModelPicker` reads, all answering from `judge-test-support`.
vi.mock("@/hooks/harnesses/use-gui-harness-catalog", async () =>
  (await import("./judge-test-support")).guiHarnessCatalogModuleMock(),
);
vi.mock("@/hooks/providers/use-providers-list-query", async () =>
  (await import("./judge-test-support")).providersListModuleMock(),
);
vi.mock("@/hooks/host/use-host-client-for-host-id", async () => ({
  ...(await import("./judge-test-support")).pickerHostMocks.clientForHostId(),
  useHostDirectoryEntryForHostId: (_hostId: string | null): null => null,
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", async () =>
  (
    await import("./judge-test-support")
  ).pickerHostMocks.reactiveHostReadiness(),
);
vi.mock("@/hooks/agent/use-host-reachability", async () =>
  (await import("./judge-test-support")).pickerHostMocks.hostReachability(),
);
// This suite's host binding is a bare fake with no directory, which the real
// hook reads; the hook has its own test.
vi.mock("@/hooks/host/use-host-credential-refusal", () => ({
  useHostCredentialRefusal: () => null,
}));

vi.mock("@/hooks/host/use-addressable-host-id", async () =>
  (await import("./judge-test-support")).pickerHostMocks.addressableHostId(),
);
vi.mock("@/hooks/host/use-host-directory-list-query", async () =>
  (await import("./judge-test-support")).pickerHostMocks.hostDirectoryList(),
);
vi.mock("@/hooks/providers/use-providers-ensure-pack-mutation", async () =>
  (await import("./judge-test-support")).pickerHostMocks.ensurePack(),
);
vi.mock(
  "@/hooks/providers/use-providers-set-profile-enabled-mutation",
  async () =>
    (await import("./judge-test-support")).pickerHostMocks.setProfileEnabled(),
);
vi.mock("@/hooks/rate-limits/use-profile-usage-comparison", async () =>
  (await import("./judge-test-support")).pickerHostMocks.profileUsage(),
);
vi.mock("react-virtuoso", async () =>
  (await import("./judge-test-support")).pickerHostMocks.virtuoso(),
);
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: () => undefined }),
}));

// ---- fixtures -------------------------------------------------------------

const CLAUDE_STORED: AutoJudgeSelection = {
  harnessId: "claude",
  model: "sonnet",
  profileId: null,
  reasoningEffort: null,
};

/** What one `autoJudge.get` answers: the record and the host's verdict. */
interface JudgeAnswer {
  readonly selection: AutoJudgeSelection | null;
  readonly effective: AutoJudgeEffective;
  readonly lastSelection?: AutoJudgeSelection | null;
}

/** One `autoJudge.get` the host has received and not yet answered. */
interface HeldGet {
  readonly succeed: (answer: JudgeAnswer) => void;
  readonly fail: () => void;
}

/** One `autoJudge.set` the host has received and not yet answered. */
interface HeldSet {
  readonly request: AutoJudgeSetRequest;
  readonly succeed: () => void;
  readonly refuse: () => void;
}

interface JudgeFixture {
  readonly queryClient: QueryClient;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  /** Every `autoJudge.set` the host has received and not yet answered. */
  readonly held: HeldSet[];
  /** How many `autoJudge.get` requests have reached the host. */
  readonly getCalls: () => number;
  /** From now on, `autoJudge.get` requests wait until `releaseGets`. */
  readonly holdGets: () => void;
  readonly releaseGets: () => void;
  /** What the record stores, before the first read. */
  readonly setStored: (selection: AutoJudgeSelection | null) => void;
  /** The `effective` every later `autoJudge.get` answers. */
  readonly setEffective: (effective: AutoJudgeEffective) => void;
  /** The `blocked` every later, non-intercepted `autoJudge.get` answers. */
  readonly setBlocked: (blocked: AutoJudgeBlocked | null) => void;
  /** The whole answer the next `autoJudge.set` echoes on success. */
  readonly setEcho: (echo: JudgeAnswer) => void;
  /** While on, each `autoJudge.get` waits in `heldGets` for the test. */
  readonly interceptGets: (on: boolean) => void;
  readonly heldGets: HeldGet[];
}

/**
 * A fresh fixture per test: a real `QueryClient`, a real `HostClient`
 * requester and a `MockHostMessenger` whose `autoJudge.set` HOLDS each call
 * until the test answers it. `autoJudge.get` answers what the last successful
 * write stored, as the host does.
 */
function createFixture(): JudgeFixture {
  const queryClient = createAppQueryClient();
  let requestSeq = 0;
  let stored: AutoJudgeSelection | null = CLAUDE_STORED;
  // What the host keeps as the last pick: the selection a switch to Automatic
  // cleared, as a 1.2 host does.
  let lastStored: AutoJudgeSelection | null = null;
  let getCalls = 0;
  let getGate: Promise<void> | null = null;
  let releaseGate: () => void = () => undefined;
  const held: HeldSet[] = [];
  const heldGets: HeldGet[] = [];
  let intercept = false;
  let effective: AutoJudgeEffective = { source: "fallback" };
  let blocked: AutoJudgeBlocked | null = null;
  let echo: JudgeAnswer | null = null;

  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => {
      requestSeq += 1;
      return `req-${String(requestSeq)}`;
    },
    handlers: {
      "autoJudge.get": async () => {
        getCalls += 1;
        // The answer is what the host stores WHEN THE REQUEST ARRIVES.
        const answer = {
          selection: stored,
          lastSelection: lastStored,
          effective,
          blocked,
        };
        if (intercept) {
          return new Promise<typeof answer>((resolve, reject) => {
            heldGets.push({
              succeed: (next) => {
                stored = next.selection;
                resolve({
                  ...next,
                  lastSelection: next.lastSelection ?? lastStored,
                  blocked: null,
                });
              },
              fail: () => reject(new Error("get refused")),
            });
          });
        }
        if (getGate !== null) await getGate;
        return answer;
      },
      "autoJudge.set": (params) =>
        new Promise<AutoJudgeSetResponse>((resolve, reject) => {
          held.push({
            request: params,
            succeed: () => {
              const answer: JudgeAnswer = echo ?? {
                selection: params.selection,
                effective: { source: "fallback" },
              };
              if (params.selection === null && stored !== null) {
                lastStored = stored;
              }
              stored = answer.selection;
              resolve({ ...answer, lastSelection: lastStored, blocked: null });
            },
            refuse: () => reject(new Error("refused")),
          });
        }),
    },
  });

  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockRemoteHostEntry.hostId ? mockRemoteHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(mockRemoteHostEntry);
  hostClientMock.mockImplementation(() => client);

  return {
    queryClient,
    messenger,
    held,
    heldGets,
    setStored: (selection): void => {
      stored = selection;
    },
    setEffective: (next): void => {
      effective = next;
    },
    setBlocked: (next): void => {
      blocked = next;
    },
    setEcho: (next): void => {
      echo = next;
    },
    interceptGets: (on): void => {
      intercept = on;
    },
    getCalls: (): number => getCalls,
    holdGets: (): void => {
      getGate = new Promise<void>((resolve) => {
        releaseGate = resolve;
      });
    },
    releaseGets: (): void => {
      getGate = null;
      releaseGate();
    },
  };
}

/** The `model` of an `autoJudge.set` request, or `null` for anything else. */ function renderTab(
  fixture: JudgeFixture,
): void {
  render(
    <QueryClientProvider client={fixture.queryClient}>
      <SurfaceActivityProvider active>
        <TooltipProvider delayDuration={0}>
          <JudgeTab />
        </TooltipProvider>
      </SurfaceActivityProvider>
    </QueryClientProvider>,
  );
}

function heldAt(fixture: JudgeFixture, index: number): HeldSet {
  const call = fixture.held.at(index);
  if (call === undefined) throw new Error(`no held autoJudge.set #${index}`);
  return call;
}

/** Resolves once every mutation in the cache, the queued pick's included, has succeeded or failed. */
async function mutationsSettled(queryClient: QueryClient): Promise<void> {
  const cache = queryClient.getMutationCache();
  await act(
    () =>
      new Promise<void>((resolve) => {
        const check = (): void => {
          const done = cache
            .getAll()
            .every(
              (mutation) =>
                mutation.state.status === "success" ||
                mutation.state.status === "error",
            );
          if (!done) return;
          unsubscribe();
          resolve();
        };
        const unsubscribe = cache.subscribe(check);
        check();
      }),
  );
}

function face(): HTMLElement {
  return screen.getByTestId("auto-judge-model-face");
}

function faceText(): string {
  return face().textContent;
}

async function storedJudgeShown(): Promise<void> {
  await waitFor(() => {
    expect(faceText()).toContain("Claude Sonnet");
  });
}

function pickerOpen(): boolean {
  return screen.queryByRole("dialog", { name: "Select model" }) !== null;
}

async function openPicker(user: UserEvent): Promise<void> {
  if (pickerOpen()) return;
  await user.click(face());
  await screen.findByRole("dialog", { name: "Select model" });
}

/** Opens the picker and clicks a provider on its rail. */
async function switchProvider(user: UserEvent, name: RegExp): Promise<void> {
  await openPicker(user);
  await user.click(await screen.findByRole("tab", { name }));
}

const JUDGE_TOAST = "Couldn't save the Auto mode judge.";

function storedToastTitles(): unknown[] {
  return toast
    .getToasts()
    .flatMap((entry) => ("title" in entry ? [entry.title] : []));
}

function autoJudgeSetCount(fixture: JudgeFixture): number {
  return fixture.messenger.calls.filter(
    (call) => call.method === "autoJudge.set",
  ).length;
}

let signIn: RealSignInBinding | null = null;

beforeEach(async () => {
  toast.dismiss();
  resetModels();
  judgeCatalog.harnessesStatus = "answered";
  judgeCatalog.harnesses = [
    harness({ id: "claude", label: "Claude Code", nativeAutoJudge: true }),
    harness({ id: "codex", label: "Codex", judgeDefaultModel: "gpt-mini" }),
  ];
  setModels("claude", {
    kind: "ready",
    models: [model("claude", "sonnet", "Claude Sonnet", {})],
  });
  setModels("codex", {
    kind: "ready",
    models: [
      model("codex", "gpt-mini", "GPT Mini", {}),
      model("codex", "gpt-big", "GPT Big", {}),
    ],
  });
  judgeCatalog.providers = [
    provider("claude-code", [profile("ambient", "ambient")]),
    provider("codex", [profile("ambient", "ambient")]),
  ];
  signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  signIn?.dispose();
  signIn = null;
  bound.binding = null;
  hostClientMock.mockReset();
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
});

/** A first pick written and held on the host, and a second queued behind it. */
async function queueSecondPick(fixture: JudgeFixture): Promise<void> {
  renderTab(fixture);
  await storedJudgeShown();
  const user = userEvent.setup();
  await switchProvider(user, /Codex/);
  await openPicker(user);
  await user.click(await screen.findByRole("option", { name: /GPT Big/ }));
  await waitFor(() => expect(fixture.held).toHaveLength(1));
  // The second pick waits in the cache behind the held one.
  expect(fixture.queryClient.getMutationCache().getAll()).toHaveLength(2);
}

describe("JudgeTab pick queued behind another when its sign-in ends", () => {
  it("sends nothing and says nothing once another account signed in", async () => {
    const fixture = createFixture();
    await queueSecondPick(fixture);

    await signIn?.switchTo("user-b");
    await act(async () => {
      heldAt(fixture, 0).succeed();
      await Promise.resolve();
    });
    await mutationsSettled(fixture.queryClient);

    expect(autoJudgeSetCount(fixture)).toBe(1);
    expect(storedToastTitles()).toEqual([]);
  });

  it("sends nothing and says its fallback once the same account re-entered", async () => {
    const fixture = createFixture();
    await queueSecondPick(fixture);

    await signIn?.reenter();
    await act(async () => {
      heldAt(fixture, 0).succeed();
      await Promise.resolve();
    });
    await mutationsSettled(fixture.queryClient);

    expect(autoJudgeSetCount(fixture)).toBe(1);
    await waitFor(() => expect(storedToastTitles()).toContain(JUDGE_TOAST));
  });
});
