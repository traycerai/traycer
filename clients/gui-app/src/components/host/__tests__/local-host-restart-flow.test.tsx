// Same boundary as `host-overview-mutations.test.tsx`: mock `@/lib/host`'s
// `useHostBinding` narrowly, spreading the real module so `hostRpcRegistry`
// (which `buildOverviewHostFixture` needs) and every other real export stay
// intact. Two more hooks are mocked equally narrowly, at their OWN leaf
// modules rather than through a wider barrel: `useHostDirectoryList` (which
// host id, if any, resolves as "the local machine") and
// `useHostClientForHostId` (which `HostClient`, if any, that id resolves
// to). Both already have their own dedicated resolution-algorithm suites
// (`use-host-client-for-host-id.test.ts`, `host-directory-service.test.ts`);
// this file is about `LocalHostRestartFlow`'s branching given their answers,
// not about re-proving how those answers are derived. There is no capability
// gate left to mock: the component no longer consults the negotiated-manifest
// registry at all, so whether a host supports `host.restart` is settled only
// by actually dialing it. `useHostRestart` stays REAL, dispatching against a
// real `HostClient` built by `buildOverviewHostFixture` (same fixture
// host-overview-mutations.test.tsx uses) - so the cooperative dispatch in
// these tests is a genuine RPC over an in-memory messenger, not a mocked
// call.
interface HostBindingFixture {
  readonly directory: {
    readonly getLocalEntry: () => HostDirectoryEntry | null;
  };
  /**
   * The app-wide/binding host id `HostRuntimeBinding.hostId` would carry.
   * Optional and unused by every pre-existing test in this file — production
   * dispatch never reads it, only the local entry's id. Set explicitly by the
   * fence test below, which binds it to a DIFFERENT host than the local
   * entry to prove the service dispatch still fences to the local one.
   */
  readonly hostId?: string | null;
}
const hostBindingMock = vi.hoisted(
  (): { current: HostBindingFixture | null } => ({ current: null }),
);
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostBinding: () => hostBindingMock.current };
});

interface DirectoryListMockState {
  readonly data: readonly HostDirectoryEntry[] | undefined;
}
const directoryListMock = vi.hoisted(
  (): { current: DirectoryListMockState } => ({
    current: { data: undefined },
  }),
);
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => directoryListMock.current,
}));

type HostClientResolver = (
  hostId: string | null,
) => HostClient<HostRpcRegistry> | null;
const clientForHostIdMock = vi.hoisted((): { current: HostClientResolver } => ({
  current: () => null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    clientForHostIdMock.current(hostId),
}));

// `HostRestartSessions` (mounted inside `LocalHostRestartFlow`'s confirm
// dialog) calls `useFocusModel()`, which pulls in `useMergedNotificationRows`
// -> ... -> `resolveSubtreeHostClient(binding, effectiveHostId)` from
// `@/lib/host` - the SAME narrowly-mocked module above, whose fixture has no
// `hostId`/`hostClient` (this suite only ever needed `directory`). That falls
// through to `binding.hostClient.createRequesterForHostId(...)`, throwing on
// the missing `hostClient` the instant either restart dialog opens. This
// suite is about dispatch behaviour, not the sessions list or the wider
// notification/auth/browser stack `useFocusModel` also reaches into, so it is
// mocked at its own leaf - same boundary as `useHostDirectoryList` and
// `useHostClientForHostId` above - rather than reconstructing that whole
// binding.
vi.mock("@/hooks/home-focus/use-focus-model", async () => {
  const { EMPTY_FOCUS_MODEL } =
    await import("@/lib/home-focus/build-focus-model");
  return { useFocusModel: () => EMPTY_FOCUS_MODEL };
});

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
  },
}));

import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { HostRpcRegistry } from "@/lib/host";
import {
  LocalHostRestartFlow,
  type LocalHostRestartFirstLeg,
} from "@/components/host/local-host-restart-flow";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { runnerMutationKeys } from "@/lib/query-keys/runner-mutation-keys";
import {
  buildOverviewHostFixture,
  buildOverviewManagement,
} from "@/components/settings/panels/__tests__/host-overview-test-support";
import {
  SERVICE_RESTART_BUSY_MESSAGE,
  SERVICE_RESTART_NO_LOCAL_HOST_MESSAGE,
  withForceOffer,
} from "@/components/host/host-restart-copy";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

const PRESENT_BINDING: HostBindingFixture = {
  directory: { getLocalEntry: () => localEntry("host-a") },
};

function localEntry(hostId: string): HostDirectoryEntry {
  return {
    hostId,
    label: hostId,
    kind: "local",
    websocketUrl: "ws://127.0.0.1:0",
    version: "1.5.0",
    transportDialability: "dialable",
  };
}

function busyMessage(subject: string): string {
  return `${subject} still keeping this host busy. Nothing was interrupted; try again when the work finishes. Force restart ends it immediately.`;
}

// A local host that resolves but is NOT dialable - `websocketUrl: null` and
// `transportDialability: "not-dialable"` - unlike `localEntry` above, which is
// always dialable. A dedicated helper rather than a parameter on `localEntry`
// itself, so every existing call site keeps its current (dialable) meaning
// unchanged.
function nonDialableLocalEntry(hostId: string): HostDirectoryEntry {
  return {
    hostId,
    label: hostId,
    kind: "local",
    websocketUrl: null,
    version: "1.5.0",
    transportDialability: "not-dialable",
  };
}

// Copied verbatim from `local-host-restart-flow.tsx` (neither constant is
// exported) so a change to the production copy breaks these assertions
// instead of silently drifting from what the user actually sees.
const UNREACHABLE_CLIENT_MESSAGE =
  "Traycer couldn't open a connection to ask this host to restart. You may " +
  "be signed out, or its credentials may be refreshing. Restarting without " +
  "asking ends whatever it is running.";
const HOST_CHANGED_DESCRIPTION =
  "This computer's host was replaced while this dialog was open, so nothing " +
  "was stopped. Restart again to check the new host.";

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

/**
 * Both the menu and tray listeners hold `requested`/`onClose` state
 * themselves and hand it to `LocalHostRestartFlow` as controlled props; this
 * harness is that same shape, with a button standing in for "the surface
 * asked to restart" so a test can invoke, dismiss, and re-invoke without
 * unmounting the flow (which is exactly what a real re-open sequence does -
 * `armedRestartIdRef` lives inside the flow instance and must survive it).
 */
function RestartFlowHarness({
  firstLeg,
}: {
  readonly firstLeg: LocalHostRestartFirstLeg;
}): ReactNode {
  const [requested, setRequested] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setRequested(true)}>
        Open restart
      </button>
      <LocalHostRestartFlow
        requested={requested}
        firstLeg={firstLeg}
        onClose={() => setRequested(false)}
      />
    </>
  );
}

function renderFlow(
  runnerHost: IRunnerHost,
  firstLeg: LocalHostRestartFirstLeg,
): void {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <RestartFlowHarness firstLeg={firstLeg} />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

async function openAndConfirm(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Open restart" }));
  await screen.findByTestId("confirm-destructive-dialog");
  fireEvent.click(screen.getByTestId("confirm-action"));
}

/** The restart window once the host did not answer, or could not be asked. */
async function findUnansweredWindow(): Promise<HTMLElement> {
  await screen.findByTestId("host-restart-dont-ask");
  return screen.getByTestId("confirm-destructive-dialog");
}

/** "Restart without asking…", then the question's own confirm. */
function restartWithoutAsking(): void {
  fireEvent.click(screen.getByTestId("host-restart-dont-ask"));
  fireEvent.click(screen.getByRole("button", { name: "Restart host" }));
}

/** The restart window once the host has answered that it cannot restart. */
async function findBusyWindow(): Promise<HTMLElement> {
  await screen.findByTestId("host-busy-force");
  return screen.getByTestId("confirm-destructive-dialog");
}

afterEach(() => {
  cleanup();
  hostBindingMock.current = null;
  directoryListMock.current = { data: undefined };
  clientForHostIdMock.current = () => null;
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.info).mockClear();
  vi.mocked(toast.message).mockClear();
});

describe("<LocalHostRestartFlow /> - no host runtime binding (ForceOnly arm)", () => {
  it("confirms straight to requestHostRespawn, never resolving a cooperative client", async () => {
    hostBindingMock.current = null;
    const clientResolver = vi.fn<HostClientResolver>(() => null);
    clientForHostIdMock.current = clientResolver;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    renderFlow(runnerHost, "cooperative");

    fireEvent.click(screen.getByRole("button", { name: "Open restart" }));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    expect(dialog.textContent).toContain("Restarting will stop");
    expect(requestHostRespawn).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(requestHostRespawn).toHaveBeenCalledTimes(1);
    });
    // The ForceOnly arm must never even ASK "which host does this id
    // resolve to" - a regression that started resolving one anyway would be
    // invisible to a mere "respawn was called" assertion.
    expect(clientResolver).not.toHaveBeenCalled();
  });

  it("a declined respawn resolves informationally, not as an error, and closes the dialog", async () => {
    hostBindingMock.current = null;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({
        kind: "declined" as const,
        message: "Another Traycer process holds the management lock.",
      }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    renderFlow(runnerHost, "cooperative");

    await openAndConfirm();

    await waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith(
        "Host not restarted",
        expect.objectContaining({
          description: "Another Traycer process holds the management lock.",
        }),
      );
    });
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
  });

  it("runs the force respawn under the shared runner.host.restart mutation key, visible cross-surface via useIsMutating", async () => {
    hostBindingMock.current = null;
    let releaseRespawn: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseRespawn = resolve;
    });
    const requestHostRespawn = vi.fn(async () => {
      await gate;
      return { kind: "restarted" as const };
    });
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    const queryClient = makeQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <RestartFlowHarness firstLeg="cooperative" />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open restart" }));
    await screen.findByTestId("confirm-destructive-dialog");
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(
        queryClient.isMutating({
          mutationKey: runnerMutationKeys.hostRestart(),
        }),
      ).toBeGreaterThan(0);
    });

    await act(async () => {
      releaseRespawn?.();
      await gate;
    });

    await waitFor(() => {
      expect(
        queryClient.isMutating({
          mutationKey: runnerMutationKeys.hostRestart(),
        }),
      ).toBe(0);
    });
  });
});

describe("<LocalHostRestartFlow /> - host runtime binding present, local host resolved (Cooperative arm)", () => {
  it("dispatches the host.restart RPC with a non-empty transitionId and never calls requestHostRespawn", async () => {
    hostBindingMock.current = PRESENT_BINDING;
    directoryListMock.current = { data: [localEntry("host-a")] };
    // No `overrideHandlers` here, deliberately: the fixture's OWN default
    // `host.restart` handler already answers `accepted` and is what feeds
    // `restartCalls()` / `restartTransitionIds()` below - an override would
    // replace that handler wholesale and silently untrack every call.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
    });
    clientForHostIdMock.current = (hostId) =>
      hostId === "host-a" ? fixture.client : null;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    renderFlow(runnerHost, "cooperative");

    await openAndConfirm();

    await waitFor(() => {
      expect(fixture.restartCalls()).toBe(1);
    });
    expect(fixture.restartTransitionIds()[0].length).toBeGreaterThan(0);
    expect(requestHostRespawn).not.toHaveBeenCalled();
  });

  it("an accepted outcome shows the success toast, closes without opening the busy dialog, and never force-respawns", async () => {
    hostBindingMock.current = PRESENT_BINDING;
    directoryListMock.current = { data: [localEntry("host-a")] };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
    });
    clientForHostIdMock.current = (hostId) =>
      hostId === "host-a" ? fixture.client : null;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    renderFlow(runnerHost, "cooperative");

    await openAndConfirm();

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Host restart requested");
    });
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    expect(requestHostRespawn).not.toHaveBeenCalled();
  });

  it.each([
    [2, "2 sessions are"],
    [1, "1 session is"],
  ] as const)(
    "busySessionCount=%i renders the exact busy copy, and Force respawns",
    async (busySessionCount, subject) => {
      hostBindingMock.current = PRESENT_BINDING;
      directoryListMock.current = { data: [localEntry("host-a")] };
      const fixture = buildOverviewHostFixture({
        hostId: "host-a",
        isLocalMachine: true,
        overrideHandlers: {
          "host.restart": () =>
            Promise.resolve({
              outcome: "busy" as const,
              verdict: {
                busySessionCount,
                blockers: null,
                busyBreakdown: null,
              },
            }),
        },
      });
      clientForHostIdMock.current = (hostId) =>
        hostId === "host-a" ? fixture.client : null;
      const requestHostRespawn = vi.fn(() =>
        Promise.resolve({ kind: "restarted" as const }),
      );
      const runnerHost = createFakeRunnerHost({ requestHostRespawn });
      renderFlow(runnerHost, "cooperative");

      await openAndConfirm();

      const busyDialog = await findBusyWindow();
      expect(busyDialog.textContent).toContain("Host is busy");
      expect(busyDialog.textContent).toContain(busyMessage(subject));
      expect(
        screen.getByRole("button", { name: "Force restart" }),
      ).not.toBeNull();

      fireEvent.click(screen.getByTestId("host-busy-force"), { detail: 1 });

      await waitFor(() => {
        expect(requestHostRespawn).toHaveBeenCalledTimes(1);
      });
    },
  );

  it("an RPC rejection says the host didn't answer, with no Force; cancelling and retrying carries the SAME transitionId", async () => {
    hostBindingMock.current = PRESENT_BINDING;
    directoryListMock.current = { data: [localEntry("host-a")] };
    const transitionIds: string[] = [];
    let attempt = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": (req) => {
          transitionIds.push(req.transitionId);
          attempt += 1;
          if (attempt === 1) {
            return Promise.reject(new Error("relay dropped the ack"));
          }
          return Promise.resolve({ outcome: "accepted" as const });
        },
      },
    });
    clientForHostIdMock.current = (hostId) =>
      hostId === "host-a" ? fixture.client : null;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    renderFlow(runnerHost, "cooperative");

    await openAndConfirm();
    const errorDialog = await findUnansweredWindow();
    expect(errorDialog.textContent).toContain(
      "This host didn't complete the restart request.",
    );
    expect(screen.queryByTestId("host-busy-force")).toBeNull();
    expect(transitionIds).toHaveLength(1);

    fireEvent.click(screen.getByTestId("confirm-cancel"));
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });

    await openAndConfirm();
    await waitFor(() => {
      expect(transitionIds).toHaveLength(2);
    });

    expect(transitionIds[1]).toBe(transitionIds[0]);
    expect(requestHostRespawn).not.toHaveBeenCalled();
  });

  it("an armed id minted against one host is not adopted when dispatching to another", async () => {
    const queryClient = makeQueryClient();
    let liveEntry: HostDirectoryEntry | null = localEntry("host-a");
    hostBindingMock.current = {
      directory: { getLocalEntry: () => liveEntry },
    };
    directoryListMock.current = { data: [localEntry("host-a")] };
    const hostATransitionIds: string[] = [];
    const hostBTransitionIds: string[] = [];
    // Host A's `host.restart` never answers definitively - it rejects, which
    // is the one outcome that keeps `armedRestartIdRef` armed rather than
    // clearing it (see "an RPC rejection says ... SAME transitionId"
    // above). That armed id is exactly what a dispatch to host B must refuse
    // to adopt.
    const hostAFixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": (req) => {
          hostATransitionIds.push(req.transitionId);
          return Promise.reject(new Error("relay dropped the ack"));
        },
      },
    });
    const hostBFixture = buildOverviewHostFixture({
      hostId: "host-b",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": (req) => {
          hostBTransitionIds.push(req.transitionId);
          return Promise.resolve({ outcome: "accepted" as const });
        },
      },
    });
    clientForHostIdMock.current = (hostId) => {
      if (hostId === "host-a") return hostAFixture.client;
      if (hostId === "host-b") return hostBFixture.client;
      return null;
    };
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    // A fresh element tree (not a reused reference) on every call: React's
    // reconciler bails out of an update entirely - without re-invoking any
    // function component below it - when a fiber's incoming props are
    // REFERENTIALLY identical to its previous props and nothing scheduled a
    // state update in that subtree. Reusing one `harness` element for both
    // `render` and `rerender` would hit exactly that bailout, since mutating
    // `hostBindingMock.current` is invisible to React - so this is a fresh
    // JSX evaluation each call, not a cosmetic difference.
    function buildHarness(): ReactNode {
      return (
        <QueryClientProvider client={queryClient}>
          <RunnerHostProvider runnerHost={runnerHost}>
            <RestartFlowHarness firstLeg="cooperative" />
          </RunnerHostProvider>
        </QueryClientProvider>
      );
    }
    const result = render(buildHarness());

    await openAndConfirm();
    const errorDialog = await findUnansweredWindow();
    expect(errorDialog.textContent).toContain(
      "This host didn't complete the restart request.",
    );
    expect(hostATransitionIds).toHaveLength(1);

    fireEvent.click(screen.getByTestId("confirm-cancel"));
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });

    // The machine's local host is now host-b. Both resolution sources have to
    // agree, or the live entry would simply win and the test would not
    // exercise the directory-list side of the switch.
    liveEntry = localEntry("host-b");
    directoryListMock.current = { data: [localEntry("host-b")] };
    result.rerender(buildHarness());

    await openAndConfirm();
    await waitFor(() => {
      expect(hostBTransitionIds).toHaveLength(1);
    });

    // The armed id from host A's ambiguous rejection must NOT have been
    // handed to host B - that would ask host B to adopt a claim it never
    // granted.
    expect(hostBTransitionIds[0]).not.toBe(hostATransitionIds[0]);
    expect(requestHostRespawn).not.toHaveBeenCalled();
  });

  it("Try again on the busy window asks the host again, and an accepted answer closes it", async () => {
    hostBindingMock.current = PRESENT_BINDING;
    directoryListMock.current = { data: [localEntry("host-a")] };
    let attempt = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": () => {
          attempt += 1;
          return Promise.resolve(
            attempt === 1
              ? {
                  outcome: "busy" as const,
                  verdict: {
                    busySessionCount: 1,
                    blockers: null,
                    busyBreakdown: null,
                  },
                }
              : { outcome: "accepted" as const },
          );
        },
      },
    });
    clientForHostIdMock.current = (hostId) =>
      hostId === "host-a" ? fixture.client : null;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    renderFlow(createFakeRunnerHost({ requestHostRespawn }), "cooperative");

    await openAndConfirm();
    await findBusyWindow();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
    expect(attempt).toBe(2);
    expect(requestHostRespawn).not.toHaveBeenCalled();
  });

  it("Try again never falls through to a respawn once the host can no longer be dialled", async () => {
    let liveEntry = localEntry("host-a");
    hostBindingMock.current = {
      directory: { getLocalEntry: () => liveEntry },
    };
    directoryListMock.current = { data: [liveEntry] };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": () =>
          Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 1,
              blockers: null,
              busyBreakdown: null,
            },
          }),
      },
    });
    clientForHostIdMock.current = () => fixture.client;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    const queryClient = makeQueryClient();
    const tree = (): ReactNode => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <RestartFlowHarness firstLeg="cooperative" />
        </RunnerHostProvider>
      </QueryClientProvider>
    );
    const view = render(tree());
    await openAndConfirm();
    await findBusyWindow();

    liveEntry = nonDialableLocalEntry("host-a");
    directoryListMock.current = { data: [liveEntry] };
    clientForHostIdMock.current = () => null;
    view.rerender(tree());
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(
        screen.getByTestId("confirm-destructive-dialog").textContent,
      ).toContain(UNREACHABLE_CLIENT_MESSAGE);
    });
    expect(requestHostRespawn).not.toHaveBeenCalled();
    expect(screen.queryByTestId("host-busy-force")).toBeNull();
    expect(screen.getByTestId("host-restart-dont-ask")).not.toBeNull();
  });

  it("Try again with no local entry left to ask calls no respawn and says the host didn't answer", async () => {
    let liveEntry: HostDirectoryEntry | null = localEntry("host-a");
    hostBindingMock.current = {
      directory: { getLocalEntry: () => liveEntry },
    };
    directoryListMock.current = { data: [localEntry("host-a")] };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": () =>
          Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 1,
              blockers: null,
              busyBreakdown: null,
            },
          }),
      },
    });
    clientForHostIdMock.current = (hostId) =>
      hostId === "host-a" ? fixture.client : null;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    const queryClient = makeQueryClient();
    const tree = (): ReactNode => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <RestartFlowHarness firstLeg="cooperative" />
        </RunnerHostProvider>
      </QueryClientProvider>
    );
    const view = render(tree());
    await openAndConfirm();
    await findBusyWindow();

    liveEntry = null;
    directoryListMock.current = { data: [] };
    view.rerender(tree());
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(requestHostRespawn).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Restart host" })).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();
    // The window says what this press found, with no Force.
    expect(
      screen.getByTestId("confirm-destructive-dialog").textContent,
    ).toContain("Host didn't answer");
    expect(screen.queryByTestId("host-busy-force")).toBeNull();
  });

  it("after a busy verdict, a fresh invoke+confirm carries a NEW transitionId", async () => {
    hostBindingMock.current = PRESENT_BINDING;
    directoryListMock.current = { data: [localEntry("host-a")] };
    const transitionIds: string[] = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": (req) => {
          transitionIds.push(req.transitionId);
          return Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 1,
              blockers: null,
              busyBreakdown: null,
            },
          });
        },
      },
    });
    clientForHostIdMock.current = (hostId) =>
      hostId === "host-a" ? fixture.client : null;
    const runnerHost = createFakeRunnerHost({});
    renderFlow(runnerHost, "cooperative");

    await openAndConfirm();
    await findBusyWindow();
    expect(transitionIds).toHaveLength(1);

    fireEvent.click(screen.getByTestId("confirm-cancel"));
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });

    await openAndConfirm();
    await waitFor(() => {
      expect(transitionIds).toHaveLength(2);
    });

    expect(transitionIds[0].length).toBeGreaterThan(0);
    expect(transitionIds[1].length).toBeGreaterThan(0);
    expect(transitionIds[0]).not.toBe(transitionIds[1]);
  });

  it("a rejection followed by a successful restart without asking clears the armed id; the next attempt mints a NEW transitionId", async () => {
    hostBindingMock.current = PRESENT_BINDING;
    directoryListMock.current = { data: [localEntry("host-a")] };
    const transitionIds: string[] = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": (req) => {
          transitionIds.push(req.transitionId);
          return Promise.reject(new Error("relay dropped the ack"));
        },
      },
    });
    clientForHostIdMock.current = (hostId) =>
      hostId === "host-a" ? fixture.client : null;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    renderFlow(runnerHost, "cooperative");

    await openAndConfirm();
    await findUnansweredWindow();
    expect(transitionIds).toHaveLength(1);

    // Force, unlike a mere cancel, is a definitive end to the action the
    // armed id names - the process it identified is gone - so
    // `useForceHostRespawn`'s `onRestarted` callback nulls
    // `armedRestartIdRef`. Contrast with "an RPC rejection says ...
    // carries the SAME transitionId" above, which cancels instead and keeps
    // the id armed.
    restartWithoutAsking();
    await waitFor(() => {
      expect(requestHostRespawn).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });

    await openAndConfirm();
    await waitFor(() => {
      expect(transitionIds).toHaveLength(2);
    });

    expect(transitionIds[1]).not.toBe(transitionIds[0]);
  });

  it("a declined restart without asking does NOT clear the armed id; the next attempt reuses the SAME transitionId", async () => {
    hostBindingMock.current = PRESENT_BINDING;
    directoryListMock.current = { data: [localEntry("host-a")] };
    const transitionIds: string[] = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": (req) => {
          transitionIds.push(req.transitionId);
          return Promise.reject(new Error("relay dropped the ack"));
        },
      },
    });
    clientForHostIdMock.current = (hostId) =>
      hostId === "host-a" ? fixture.client : null;
    // `declined` performed nothing - the host was removed, or another
    // process holds the management lock - so it must NOT be treated as the
    // definitive end that a real respawn is in the test above.
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({
        kind: "declined" as const,
        message: "Another Traycer process holds the management lock.",
      }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    renderFlow(runnerHost, "cooperative");

    await openAndConfirm();
    await findUnansweredWindow();
    expect(transitionIds).toHaveLength(1);

    restartWithoutAsking();
    await waitFor(() => {
      expect(requestHostRespawn).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });

    await openAndConfirm();
    await waitFor(() => {
      expect(transitionIds).toHaveLength(2);
    });

    expect(transitionIds[1]).toBe(transitionIds[0]);
  });

  it("attempts the cooperative RPC even when the host rejects it (too old for host.restart), respawning once only after Restart without asking then Restart host", async () => {
    hostBindingMock.current = PRESENT_BINDING;
    directoryListMock.current = { data: [localEntry("host-a")] };
    // No capability gate is consulted anymore, so there is nothing left to
    // record on the negotiated-manifest registry to steer this test: the
    // cooperative RPC is dialed unconditionally, and a host too old to have
    // `host.restart` proves that by rejecting the dial itself rather than by
    // a cached manifest saying so up front.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": () =>
          Promise.reject(new Error("host too old for host.restart")),
      },
    });
    clientForHostIdMock.current = (hostId) =>
      hostId === "host-a" ? fixture.client : null;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    renderFlow(runnerHost, "cooperative");

    await openAndConfirm();

    const errorDialog = await findUnansweredWindow();
    expect(errorDialog.textContent).toContain(
      "This host didn't complete the restart request.",
    );
    expect(requestHostRespawn).not.toHaveBeenCalled();

    restartWithoutAsking();

    await waitFor(() => {
      expect(requestHostRespawn).toHaveBeenCalledTimes(1);
    });
  });

  it("Restart without asking still uses the plain respawn where there is a host management bridge", async () => {
    hostBindingMock.current = PRESENT_BINDING;
    directoryListMock.current = { data: [localEntry("host-a")] };
    clientForHostIdMock.current = () => null;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runDoctorRepairQueued = vi.fn(() =>
      Promise.resolve({ kind: "applied" as const }),
    );
    renderFlow(
      createFakeRunnerHost({
        requestHostRespawn,
        hostManagement: buildOverviewManagement({ runDoctorRepairQueued }),
      }),
      "cooperative",
    );

    await openAndConfirm();
    await findUnansweredWindow();
    restartWithoutAsking();

    await waitFor(() => {
      expect(requestHostRespawn).toHaveBeenCalledTimes(1);
    });
    expect(runDoctorRepairQueued).not.toHaveBeenCalled();
  });

  it("falls back to requestHostRespawn directly when no local directory entry resolves", async () => {
    hostBindingMock.current = {
      directory: { getLocalEntry: () => null },
    };
    directoryListMock.current = { data: [] };
    const clientResolver = vi.fn<HostClientResolver>(() => null);
    clientForHostIdMock.current = clientResolver;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    renderFlow(runnerHost, "cooperative");

    await openAndConfirm();

    await waitFor(() => {
      expect(requestHostRespawn).toHaveBeenCalledTimes(1);
    });
    // Resolved with `null` (no local id to look up), not skipped outright -
    // distinguishing this from the ForceOnly arm's "never even asks" shape.
    expect(clientResolver).toHaveBeenCalledWith(null);
  });

  it("the LIVE local host id wins over a stale query-list entry, dispatching against the live host's client only", async () => {
    hostBindingMock.current = {
      directory: { getLocalEntry: () => localEntry("host-live") },
    };
    // The query is deliberately stale here - it still serves a DIFFERENT
    // `kind: "local"` entry, the shape `useHostDirectoryList` can be in right
    // after a local host identity change, since it retains previous data
    // across a refetch. Dispatching there would ask one host to stand down
    // while the force leg kills another.
    directoryListMock.current = { data: [localEntry("host-stale")] };
    const liveFixture = buildOverviewHostFixture({
      hostId: "host-live",
      isLocalMachine: true,
    });
    const staleFixture = buildOverviewHostFixture({
      hostId: "host-stale",
      isLocalMachine: true,
    });
    clientForHostIdMock.current = (hostId) => {
      if (hostId === "host-live") return liveFixture.client;
      if (hostId === "host-stale") return staleFixture.client;
      return null;
    };
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    renderFlow(runnerHost, "cooperative");

    await openAndConfirm();

    await waitFor(() => {
      expect(liveFixture.restartCalls()).toBe(1);
    });
    expect(staleFixture.restartCalls()).toBe(0);
    expect(requestHostRespawn).not.toHaveBeenCalled();
  });
});

describe("<LocalHostRestartFlow /> - a local host identity change under an open force offer", () => {
  it("a host identity change while the offer is open dismisses it and returns to the confirm step", async () => {
    const queryClient = makeQueryClient();
    hostBindingMock.current = {
      directory: { getLocalEntry: () => localEntry("host-a") },
    };
    directoryListMock.current = { data: [localEntry("host-a")] };
    let restartCallCount = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": () => {
          restartCallCount += 1;
          return Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 1,
              blockers: null,
              busyBreakdown: null,
            },
          });
        },
      },
    });
    clientForHostIdMock.current = (hostId) =>
      hostId === "host-a" ? fixture.client : null;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    // A fresh element tree (not a reused reference) on every call: React's
    // reconciler bails out of an update entirely - without re-invoking any
    // function component below it - when a fiber's incoming props are
    // REFERENTIALLY identical to its previous props and nothing scheduled a
    // state update in that subtree. Reusing one `harness` element for both
    // `render` and `rerender` would hit exactly that bailout, since mutating
    // `hostBindingMock.current` is invisible to React - so this is a fresh
    // JSX evaluation each call, not a cosmetic difference.
    function buildHarness(): ReactNode {
      return (
        <QueryClientProvider client={queryClient}>
          <RunnerHostProvider runnerHost={runnerHost}>
            <RestartFlowHarness firstLeg="cooperative" />
          </RunnerHostProvider>
        </QueryClientProvider>
      );
    }
    const result = render(buildHarness());

    await openAndConfirm();
    await findBusyWindow();
    expect(restartCallCount).toBe(1);

    // The machine's local host identity changed while the offer sat open -
    // both resolution sources now describe host-b.
    hostBindingMock.current = {
      directory: { getLocalEntry: () => localEntry("host-b") },
    };
    directoryListMock.current = { data: [localEntry("host-b")] };
    result.rerender(buildHarness());

    await waitFor(() => {
      expect(screen.queryByTestId("host-busy-force")).toBeNull();
    });
    expect(screen.getByRole("button", { name: "Restart host" })).not.toBeNull();
    expect(requestHostRespawn).not.toHaveBeenCalled();
  });

  it("a Force click after the live host changed under an open offer refuses and explains, instead of killing the new host", async () => {
    // A mutable (non-readonly) local type so the SAME object the component
    // captures via `hostBindingMock.current` can have its `getLocalEntry`
    // swapped out from under it, without a re-render - reproducing a click
    // processed against a previously committed render.
    const mutableBinding: {
      directory: { getLocalEntry: () => HostDirectoryEntry | null };
    } = {
      directory: { getLocalEntry: () => localEntry("host-a") },
    };
    hostBindingMock.current = mutableBinding;
    directoryListMock.current = { data: [localEntry("host-a")] };
    let restartCallCount = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": () => {
          restartCallCount += 1;
          return Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 1,
              blockers: null,
              busyBreakdown: null,
            },
          });
        },
      },
    });
    clientForHostIdMock.current = (hostId) =>
      hostId === "host-a" ? fixture.client : null;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    renderFlow(runnerHost, "cooperative");

    await openAndConfirm();
    await findBusyWindow();
    expect(restartCallCount).toBe(1);

    // Mutate the SAME binding object the component already captured, WITHOUT
    // re-rendering. `onForce` closes over `mutableBinding` (via
    // `hostBindingMock.current`, read during render) and re-reads
    // `getLocalEntry()` live at click time, so this changes what the click
    // sees without the component ever re-rendering against host-b.
    mutableBinding.directory.getLocalEntry = () => localEntry("host-b");

    fireEvent.click(screen.getByTestId("host-busy-force"), { detail: 1 });

    await waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith(
        "Host changed",
        expect.objectContaining({
          description:
            "This computer's host was replaced while this dialog was open, so nothing was stopped. Restart again to check the new host.",
        }),
      );
    });
    expect(requestHostRespawn).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
  });
});

describe("<LocalHostRestartFlow /> - the local host is lost under an open answer", () => {
  function busyHostFixture() {
    return buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.restart": () =>
          Promise.resolve({
            outcome: "busy" as const,
            verdict: {
              busySessionCount: 1,
              blockers: null,
              busyBreakdown: null,
            },
          }),
      },
    });
  }

  /** A busy window whose local host can be taken away and given back. */
  async function openBusyWindow(
    requestHostRespawn: IRunnerHost["requestHostRespawn"],
  ): Promise<(entry: HostDirectoryEntry | null) => void> {
    let liveEntry: HostDirectoryEntry | null = localEntry("host-a");
    hostBindingMock.current = {
      directory: { getLocalEntry: () => liveEntry },
    };
    directoryListMock.current = { data: [liveEntry] };
    const fixture = busyHostFixture();
    clientForHostIdMock.current = (hostId) =>
      hostId === "host-a" ? fixture.client : null;
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    const queryClient = makeQueryClient();
    const tree = (): ReactNode => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <RestartFlowHarness firstLeg="cooperative" />
        </RunnerHostProvider>
      </QueryClientProvider>
    );
    const view = render(tree());
    await openAndConfirm();
    await findBusyWindow();
    return (entry) => {
      liveEntry = entry;
      directoryListMock.current = { data: entry === null ? [] : [entry] };
      view.rerender(tree());
    };
  }

  it("stops offering Force while there is no local host, and offers it again when the same one is back", async () => {
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const setLocalHost = await openBusyWindow(requestHostRespawn);

    setLocalHost(null);

    const dialog = screen.getByTestId("confirm-destructive-dialog");
    expect(dialog.textContent).toContain("Host is busy");
    expect(dialog.textContent).not.toContain(
      "Force restart ends it immediately.",
    );
    expect(screen.queryByTestId("host-busy-force")).toBeNull();
    expect(requestHostRespawn).not.toHaveBeenCalled();

    setLocalHost(localEntry("host-a"));

    expect(screen.getByTestId("host-busy-force")).not.toBeNull();
  });

  it("keeps the Force button working while a forced restart takes the host off the list", async () => {
    const respawn = Promise.withResolvers<{ readonly kind: "restarted" }>();
    const setLocalHost = await openBusyWindow(() => respawn.promise);
    fireEvent.click(screen.getByTestId("host-busy-force"), { detail: 1 });
    await waitFor(() => {
      expect(
        screen.getByTestId("host-busy-force").hasAttribute("disabled"),
      ).toBe(true);
    });

    setLocalHost(null);

    expect(screen.getByTestId("host-busy-force").hasAttribute("disabled")).toBe(
      true,
    );
    expect(
      screen
        .getByRole("button", { name: "Try again" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    await act(async () => {
      respawn.resolve({ kind: "restarted" });
      await respawn.promise;
    });
  });

  it.each([
    {
      press: "Force restart",
      answer: () => busyHostFixture(),
      untilPress: async () => {
        await findBusyWindow();
        return screen.getByTestId("host-busy-force");
      },
    },
    {
      press: "the confirm after Restart without asking",
      answer: () =>
        buildOverviewHostFixture({
          hostId: "host-a",
          isLocalMachine: true,
          overrideHandlers: {
            "host.restart": () => Promise.reject(new Error("no answer")),
          },
        }),
      untilPress: async () => {
        await findUnansweredWindow();
        fireEvent.click(screen.getByTestId("host-restart-dont-ask"));
        return screen.getByRole("button", { name: "Restart host" });
      },
    },
  ])(
    "$press dispatches nothing when the host was lost after the render",
    async ({ answer, untilPress }) => {
      const binding: {
        directory: { getLocalEntry: () => HostDirectoryEntry | null };
      } = { directory: { getLocalEntry: () => localEntry("host-a") } };
      hostBindingMock.current = binding;
      directoryListMock.current = { data: [localEntry("host-a")] };
      const fixture = answer();
      clientForHostIdMock.current = (hostId) =>
        hostId === "host-a" ? fixture.client : null;
      const requestHostRespawn = vi.fn(() =>
        Promise.resolve({ kind: "restarted" as const }),
      );
      const runDoctorRepairQueued = vi.fn(() =>
        Promise.resolve({ kind: "applied" as const }),
      );
      renderFlow(
        createFakeRunnerHost({
          requestHostRespawn,
          hostManagement: buildOverviewManagement({ runDoctorRepairQueued }),
        }),
        "cooperative",
      );
      await openAndConfirm();
      const button = await untilPress();

      binding.directory.getLocalEntry = () => null;
      fireEvent.click(button, { detail: 1 });

      expect(toast.info).toHaveBeenCalledWith("Host not restarted", {
        description: SERVICE_RESTART_NO_LOCAL_HOST_MESSAGE,
      });
      expect(requestHostRespawn).not.toHaveBeenCalled();
      expect(runDoctorRepairQueued).not.toHaveBeenCalled();
    },
  );
});

describe("<LocalHostRestartFlow /> - confirm re-reads the live local host (Finding 1)", () => {
  it("a host identity change between render and confirm refuses instead of dispatching", async () => {
    // A mutable (non-readonly) local binding object - NOT the shared
    // `PRESENT_BINDING` - so its `getLocalEntry` can be swapped out from
    // under the component after the confirm dialog is already open, without
    // a re-render: `onConfirm` re-reads `getLocalEntry()` live at click time
    // via `liveHostIdNow()`, exactly like the Force click already did.
    const mutableBinding: {
      directory: { getLocalEntry: () => HostDirectoryEntry | null };
    } = {
      directory: { getLocalEntry: () => localEntry("host-a") },
    };
    hostBindingMock.current = mutableBinding;
    directoryListMock.current = { data: [localEntry("host-a")] };
    // No `overrideHandlers` here, deliberately: the fixture's OWN default
    // `host.restart` handler is what `restartCalls()` below tracks - if the
    // confirm dispatched cooperatively despite the host change, this would
    // catch it.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
    });
    clientForHostIdMock.current = (hostId) =>
      hostId === "host-a" ? fixture.client : null;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    renderFlow(runnerHost, "cooperative");

    // Open the confirm dialog but do NOT confirm yet - `openAndConfirm()`
    // clicks confirm immediately, which is not what this test needs.
    fireEvent.click(screen.getByRole("button", { name: "Open restart" }));
    await screen.findByTestId("confirm-destructive-dialog");

    // Mutate the SAME binding object the component already captured,
    // WITHOUT re-rendering, so `getLocalEntry()` now answers host-b.
    mutableBinding.directory.getLocalEntry = () => localEntry("host-b");

    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith(
        "Host changed",
        expect.objectContaining({ description: HOST_CHANGED_DESCRIPTION }),
      );
    });
    expect(fixture.restartCalls()).toBe(0);
    expect(requestHostRespawn).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
  });
});

describe("<LocalHostRestartFlow /> - a dialable host with no client is offered force explicitly (Finding 2)", () => {
  it("a dialable local host with no client says it couldn't be asked instead of killing it", async () => {
    hostBindingMock.current = {
      directory: { getLocalEntry: () => localEntry("host-a") },
    };
    directoryListMock.current = { data: [localEntry("host-a")] };
    // `localEntry` already builds a dialable entry - verify that, since it
    // is exactly what makes this case "offer-force" rather than "force".
    const entry = localEntry("host-a");
    expect(entry.websocketUrl).not.toBeNull();
    expect(entry.transportDialability).toBe("dialable");
    // Simulates a renderer with no authenticated request context (signed
    // out, or a credential lease being released): the host resolves and
    // looks reachable, but no client could be built for it.
    clientForHostIdMock.current = () => null;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    renderFlow(runnerHost, "cooperative");

    await openAndConfirm();

    expect(requestHostRespawn).not.toHaveBeenCalled();
    const offerDialog = await findUnansweredWindow();
    expect(offerDialog.textContent).toContain(UNREACHABLE_CLIENT_MESSAGE);

    restartWithoutAsking();

    await waitFor(() => {
      expect(requestHostRespawn).toHaveBeenCalledTimes(1);
    });
  });

  it("a local host that is not dialable still force-restarts in one click", async () => {
    hostBindingMock.current = {
      directory: { getLocalEntry: () => nonDialableLocalEntry("host-a") },
    };
    directoryListMock.current = { data: [nonDialableLocalEntry("host-a")] };
    // Same "no client could be built" resolver as the dialable case above -
    // the only difference is dialability, which is what must decide between
    // an explicit force offer and the one-click down-host recovery path.
    clientForHostIdMock.current = () => null;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    renderFlow(runnerHost, "cooperative");

    await openAndConfirm();

    await waitFor(() => {
      expect(requestHostRespawn).toHaveBeenCalledTimes(1);
    });
    // Pins that the down-host recovery path stays a single click: the busy/
    // force-offer dialog must never have appeared along the way.
    expect(screen.queryByTestId("host-busy-force")).toBeNull();
  });
});

// The lifecycle card's `firstLeg="service"` arm. Uses the
// SAME bound/unbound split as the cooperative-first tests above, but through
// `restartHostServiceIfHostIdle` instead of the `host.restart` RPC or a
// straight-to-force respawn.
describe('<LocalHostRestartFlow /> - firstLeg="service" (the lifecycle card idle-gated restart)', () => {
  it("confirm calls restartHostServiceIfHostIdle with the local entry's host id, never the cooperative host.restart RPC nor requestHostRespawn", async () => {
    hostBindingMock.current = PRESENT_BINDING;
    directoryListMock.current = { data: [localEntry("host-a")] };
    // A working cooperative client IS resolvable here, deliberately - the
    // point is that the service leg never even tries it.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
    });
    clientForHostIdMock.current = (hostId) =>
      hostId === "host-a" ? fixture.client : null;
    const restartHostServiceIfHostIdle = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({
      requestHostRespawn,
      hostManagement: buildOverviewManagement({
        restartHostServiceIfHostIdle,
      }),
    });
    renderFlow(runnerHost, "service");

    await openAndConfirm();

    await waitFor(() => {
      expect(restartHostServiceIfHostIdle).toHaveBeenCalledTimes(1);
    });
    expect(restartHostServiceIfHostIdle).toHaveBeenCalledWith({
      expectedHostId: "host-a",
    });
    expect(requestHostRespawn).not.toHaveBeenCalled();
    expect(fixture.restartCalls()).toBe(0);
  });

  // FENCE: the binding's own app-wide host id (`HostRuntimeBinding.hostId`,
  // which production never reads) is a DIFFERENT, remote host than the local
  // entry `directory.getLocalEntry()` resolves. `dispatchService` must still
  // fence to the LOCAL entry's id - a regression that swapped in
  // `binding.hostId` would send the wrong `expectedHostId` here and this test
  // would catch it while the "confirm calls..." test above could not (there
  // the two ids never diverge).
  it("FENCE: a different app-wide/binding host id than the local entry still dispatches to the local entry's id", async () => {
    hostBindingMock.current = {
      directory: { getLocalEntry: () => localEntry("host-a") },
      hostId: "host-remote",
    };
    directoryListMock.current = { data: [localEntry("host-a")] };
    clientForHostIdMock.current = () => null;
    const restartHostServiceIfHostIdle = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({
      hostManagement: buildOverviewManagement({
        restartHostServiceIfHostIdle,
      }),
    });
    renderFlow(runnerHost, "service");

    await openAndConfirm();

    await waitFor(() => {
      expect(restartHostServiceIfHostIdle).toHaveBeenCalledWith({
        expectedHostId: "host-a",
      });
    });
  });

  it("a host identity change between render and confirm refuses instead of dispatching", async () => {
    // Same mutable-binding technique as the cooperative-arm test
    // above: `getLocalEntry` is swapped out from under the mounted component
    // after the confirm dialog is already open, no re-render.
    const mutableBinding: {
      directory: { getLocalEntry: () => HostDirectoryEntry | null };
    } = {
      directory: { getLocalEntry: () => localEntry("host-a") },
    };
    hostBindingMock.current = mutableBinding;
    directoryListMock.current = { data: [localEntry("host-a")] };
    const restartHostServiceIfHostIdle = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({
      hostManagement: buildOverviewManagement({
        restartHostServiceIfHostIdle,
      }),
    });
    renderFlow(runnerHost, "service");

    fireEvent.click(screen.getByRole("button", { name: "Open restart" }));
    await screen.findByTestId("confirm-destructive-dialog");

    mutableBinding.directory.getLocalEntry = () => localEntry("host-b");

    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith(
        "Host changed",
        expect.objectContaining({ description: HOST_CHANGED_DESCRIPTION }),
      );
    });
    expect(restartHostServiceIfHostIdle).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
  });

  it("no local directory entry resolves - declined toast, nothing dispatched", async () => {
    hostBindingMock.current = {
      directory: { getLocalEntry: () => null },
    };
    directoryListMock.current = { data: [] };
    const restartHostServiceIfHostIdle = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({
      requestHostRespawn,
      hostManagement: buildOverviewManagement({
        restartHostServiceIfHostIdle,
      }),
    });
    renderFlow(runnerHost, "service");

    await openAndConfirm();

    await waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith(
        "Host not restarted",
        expect.objectContaining({
          description: SERVICE_RESTART_NO_LOCAL_HOST_MESSAGE,
        }),
      );
    });
    expect(restartHostServiceIfHostIdle).not.toHaveBeenCalled();
    expect(requestHostRespawn).not.toHaveBeenCalled();
  });

  it("host-busy opens the busy dialog with SERVICE_RESTART_BUSY_MESSAGE; Force queues the restart fenced to that host", async () => {
    hostBindingMock.current = PRESENT_BINDING;
    directoryListMock.current = { data: [localEntry("host-a")] };
    clientForHostIdMock.current = () => null;
    const restartHostServiceIfHostIdle = vi.fn(() =>
      Promise.resolve({ kind: "host-busy" as const }),
    );
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runDoctorRepairQueued = vi.fn(() =>
      Promise.resolve({ kind: "applied" as const }),
    );
    const runnerHost = createFakeRunnerHost({
      requestHostRespawn,
      hostManagement: buildOverviewManagement({
        restartHostServiceIfHostIdle,
        runDoctorRepairQueued,
      }),
    });
    renderFlow(runnerHost, "service");

    await openAndConfirm();

    const busyDialog = await findBusyWindow();
    expect(busyDialog.textContent).toContain(
      withForceOffer(SERVICE_RESTART_BUSY_MESSAGE),
    );
    expect(requestHostRespawn).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("host-busy-force"), { detail: 1 });

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Host restart requested");
    });
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    expect(runDoctorRepairQueued).toHaveBeenCalledExactlyOnceWith({
      repair: "restart",
      expectedHostId: "host-a",
    });
    expect(requestHostRespawn).not.toHaveBeenCalled();
  });

  it("a declined forced restart of the busy host shows the declined toast", async () => {
    hostBindingMock.current = PRESENT_BINDING;
    directoryListMock.current = { data: [localEntry("host-a")] };
    const runnerHost = createFakeRunnerHost({
      hostManagement: buildOverviewManagement({
        restartHostServiceIfHostIdle: () =>
          Promise.resolve({ kind: "host-busy" as const }),
        runDoctorRepairQueued: () =>
          Promise.resolve({
            kind: "declined" as const,
            message: "This computer's host is no longer that one.",
          }),
      }),
    });
    renderFlow(runnerHost, "service");

    await openAndConfirm();
    await findBusyWindow();
    fireEvent.click(screen.getByTestId("host-busy-force"), { detail: 1 });

    await waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith("Host not restarted", {
        description: "This computer's host is no longer that one.",
      });
    });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("Cancel on the busy window closes without ever calling requestHostRespawn", async () => {
    hostBindingMock.current = PRESENT_BINDING;
    directoryListMock.current = { data: [localEntry("host-a")] };
    clientForHostIdMock.current = () => null;
    const restartHostServiceIfHostIdle = vi.fn(() =>
      Promise.resolve({ kind: "host-busy" as const }),
    );
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({
      requestHostRespawn,
      hostManagement: buildOverviewManagement({
        restartHostServiceIfHostIdle,
      }),
    });
    renderFlow(runnerHost, "service");

    await openAndConfirm();
    await findBusyWindow();

    fireEvent.click(screen.getByTestId("confirm-cancel"));

    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
    expect(requestHostRespawn).not.toHaveBeenCalled();
  });

  it('a "restarted" outcome shows the requested toast and closes', async () => {
    hostBindingMock.current = PRESENT_BINDING;
    directoryListMock.current = { data: [localEntry("host-a")] };
    clientForHostIdMock.current = () => null;
    const restartHostServiceIfHostIdle = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({
      hostManagement: buildOverviewManagement({
        restartHostServiceIfHostIdle,
      }),
    });
    renderFlow(runnerHost, "service");

    await openAndConfirm();

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Host restart requested");
    });
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
  });

  it('a "declined" outcome shows the declined toast with the outcome\'s message', async () => {
    hostBindingMock.current = PRESENT_BINDING;
    directoryListMock.current = { data: [localEntry("host-a")] };
    clientForHostIdMock.current = () => null;
    const restartHostServiceIfHostIdle = vi.fn(() =>
      Promise.resolve({
        kind: "declined" as const,
        message: "Another Traycer process holds the management lock.",
      }),
    );
    const runnerHost = createFakeRunnerHost({
      hostManagement: buildOverviewManagement({
        restartHostServiceIfHostIdle,
      }),
    });
    renderFlow(runnerHost, "service");

    await openAndConfirm();

    await waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith(
        "Host not restarted",
        expect.objectContaining({
          description: "Another Traycer process holds the management lock.",
        }),
      );
    });
  });

  it("no host runtime binding at all - declined toast, requestHostRespawn never called (the ForceOnly arm's fallback is NOT used)", async () => {
    hostBindingMock.current = null;
    const requestHostRespawn = vi.fn(() =>
      Promise.resolve({ kind: "restarted" as const }),
    );
    const runnerHost = createFakeRunnerHost({ requestHostRespawn });
    renderFlow(runnerHost, "service");

    await openAndConfirm();

    await waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith(
        "Host not restarted",
        expect.objectContaining({
          description: SERVICE_RESTART_NO_LOCAL_HOST_MESSAGE,
        }),
      );
    });
    expect(requestHostRespawn).not.toHaveBeenCalled();
  });
});
