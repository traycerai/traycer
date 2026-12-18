import {
  cleanupBoundDispatchFixture,
  scopeOverrides,
  hostBindingMock,
  METHODS_WITH_BOUND,
  METHODS_WITHOUT_BOUND,
  record,
  scopeFrom,
  bindingWith,
  bindingWithMutableEntry,
  panelElement,
  renderPanel,
  attempt,
  stagedWaitFixture,
  parkedContinuationFixture,
  installRecord,
  managedInstallation,
} from "@/components/settings/panels/__tests__/host-overview-bound-dispatch-fixture";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ManifestMethodEntry } from "@traycer/protocol/framework/index";
import type { HostStatusUpdateOperationV2 } from "@traycer/protocol/host/status/index";
import type { HostGetInstallationInfoResponseV11 } from "@traycer/protocol/host/maintenance/index";
import {
  HOST_UPDATE_CLI_FAILED_REASONS,
  HOST_UPDATE_KNOWN_INDETERMINATE_DISPATCH_REASONS,
} from "@traycer/protocol/config/host-update-bound-dispatch-reasons";
import {
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  markMayHaveReachedHost,
  markNeverSent,
  mayHaveReachedHost,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { hostQueryKeys } from "@/lib/query-keys";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  resetHostServiceWriteLatchesForTest,
  useHostServiceWriteLatchStore,
} from "@/components/settings/panels/host-service-write-latch-store";
import * as latchStoreModule from "@/components/settings/panels/host-service-write-latch-store";
import {
  buildOverviewHostFixture,
  selectHostOverviewTab,
  updateCheckManifest,
  type OverviewHostFixture,
} from "@/components/settings/panels/__tests__/host-overview-test-support";

afterEach(cleanupBoundDispatchFixture);

/**
 * The bound control behind the page's OWN gates.
 *
 * `main` gave the card's three legacy controls a live status read plus the
 * two page-wide gates the header's Restart and the region's Update now take
 * (`restartDegrade` / `updates.degrade`, `anyPending`); the reconciliation
 * puts the bound control behind the same two, because a control whose confirm
 * the render-time rules would close in the same commit is not a control.
 *
 * A live STATUS read is deliberately not pinned here as a fourth case: the
 * projector already demotes a stale wire observation to `unknown`, so
 * `deriveAttemptControl` finds no `waiting-to-activate` kind to key on and
 * the control is gone before `statusLive` is consulted. Passing `statusLive`
 * rather than `usable` is the uniform statement of a rule the view enforces,
 * not an independently falsifiable guard, and a pin claiming otherwise would
 * be green under its own ablation.
 */
describe("HostOverviewPanel — the bound control takes the page's gates (ticket 08)", () => {
  /** The parked `waiting-to-activate` frame used by these gate and copy pins. */
  function parkedActivationFixture(
    overrides: Record<string, unknown>,
    busySessionCount: number,
  ): OverviewHostFixture {
    return buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation: attempt({
            phase: "waiting-to-activate",
            execution: "parked",
            targetVersion: "1.6.0",
            busySessionCount,
          }),
          updateTransaction: {
            recordSchemaVersion: 2 as const,
            authority: "attempt" as const,
          },
          storeFormats: null,
          install: null,
          processMemory: null,
          crossHostMessaging: null,
          sessions: null,
          updatesExternallyManaged: null,
          previousExit: null,
          recordsHub: false,
        }),
        ...overrides,
      },
    });
  }

  it("(n1) the page-wide gate WITHDRAWS the bound Restart while it is armed, and the control returns when it clears", async () => {
    // `anyPending`, reached through the accepted latch — the same gate that
    // freezes Check now, Update now and the header's Restart. Falsification:
    // drop `|| anyPending` from `openBoundOffer` in `host-overview-panel.tsx`
    // and the second assertion below stays green with a button on screen
    // whose confirm the stale-open rule closes in the commit it opens.
    const fixture = parkedActivationFixture({}, 2);
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // Control: the same park, same host, gate clear — the button IS offered,
    // so the absence below is the gate's and not the fixture's.
    await screen.findByTestId("host-overview-operation-restart");

    act(() => {
      useHostServiceWriteLatchStore
        .getState()
        .armUpdateInstallAccepted("host-a");
    });
    await waitFor(() => {
      expect(
        screen.queryByTestId("host-overview-operation-restart"),
      ).toBeNull();
    });
    // The park itself is still reported — the evidence stays, the dispatch
    // does not — which is what makes this a withdrawal rather than the card
    // disappearing for some other reason.
    expect(
      screen.getByTestId("host-overview-operation-phase").textContent,
    ).toContain("Update installed");

    act(() => {
      useHostServiceWriteLatchStore
        .getState()
        .releaseUpdateInstallAccepted("host-a");
    });
    await screen.findByTestId("host-overview-operation-restart");
  });

  it("(n2) a RETIRED updates region withdraws the bound Restart, and closes an offer that is already open", async () => {
    // The region gate `main` put on the card's Force update…, applied to the
    // bound control and to the offer it opens. Two halves, two
    // falsifications: drop `updates.degrade !== null` from `openBoundOffer`
    // and the button survives the withdrawal of `host.update.install`; drop
    // the `boundOffer !== null && updates.degrade !== null` close rule and
    // the dialog stays answerable over a region that renders a notice in
    // place of the card's controls.
    //
    // `host.update.install` is deliberately the method withdrawn rather than
    // `host.update.activate`: withdrawing the bound method itself would take
    // the control away through `deriveAttemptControl`'s own `canActivate`
    // gate (pin (k) covers that route) and prove nothing about the region.
    const fixture = parkedActivationFixture({}, 2);
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-restart"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");

    // The negotiated set is a subscribed store, so re-recording it under the
    // mounted page is the same signal a re-handshake sends. Recorded as a
    // MANIFEST rather than through this file's `record` helper, which pins
    // `host.update.install`'s version unconditionally and so would put the
    // method straight back into the negotiated set.
    act(() => {
      const manifest: Record<string, ManifestMethodEntry> = {};
      for (const method of METHODS_WITH_BOUND) {
        if (method === "host.update.install") continue;
        manifest[method] = { major: 1, minor: 0 };
      }
      recordNegotiatedHostManifest("host-a", manifest);
    });

    await waitFor(() => {
      expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    });
    expect(screen.queryByTestId("host-overview-operation-restart")).toBeNull();
  });

  it("(n3) the bound confirmation marks itself as an UPDATE, like the region's force and unlike the force-restart beside it", async () => {
    // `HostBusyForceDeferDialog` grew a `purpose` in `main` precisely because
    // one page can mount more than one of these and a pin on the shared test
    // id cannot tell them apart. Force here dispatches a bound UPDATE method
    // on both legs — an activation's restart is the update finishing, not a
    // `host.restart` — so this dialog is an update's. Falsification: pass
    // `purpose="restart"` at the bound dialog in `host-overview-panel.tsx`
    // and the assertion below reddens.
    const fixture = parkedActivationFixture({}, 2);
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-restart"),
    );
    const dialog = await screen.findByTestId("host-busy-force-defer-dialog");
    expect(dialog.getAttribute("data-purpose")).toBe("update");
    // And the heading is the bound offer's own, not the "Host is busy" the
    // two legacy confirmations state: this park is typically an idle host
    // waiting to be restarted.
    expect(dialog.textContent).toContain("Restart to finish the update");
  });

  it("a zero-count bound activation confirmation says the restart finishes the update without claiming it ends sessions", async () => {
    const fixture = parkedActivationFixture({}, 0);
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-restart"),
    );
    const dialog = await screen.findByTestId("host-busy-force-defer-dialog");
    expect(dialog.textContent).toContain(
      "Restarting the host now finishes the update.",
    );
    expect(dialog.textContent).not.toContain("ends 0 sessions");
  });
});

/**
 * WHAT DEFER PROMISES, by park.
 *
 * The staged-wait force's Defer was rewritten because a stage on disk has
 * nobody scheduled to install it. The rule it established is about EVIDENCE,
 * not phrasing, so the three dialogs land differently and nothing pinned that:
 * the `waiting-for-work` park is resumed by the reconciler and keeps the
 * promise; the `waiting-to-activate` park is resumed by nobody and must not.
 */
describe("HostOverviewPanel — the Defer promise follows the continuation (ticket 08)", () => {
  it("(n4) the ACTIVATION dialog promises no continuation; the BUSY-PARK dialog does", async () => {
    // Falsification, both halves at once: give `boundDispatchMessage`'s
    // `activate` arm the continue arm's Defer sentence (or hoist one sentence
    // for both intents) and the first `not.toContain` reddens; take the
    // promise off the `continue` arm and the second assertion reddens.
    const PROMISE = "continue on its own once the host is idle";

    const activateFixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount: 2,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation: attempt({
            phase: "waiting-to-activate",
            execution: "parked",
            targetVersion: "1.6.0",
            busySessionCount: 2,
          }),
          updateTransaction: {
            recordSchemaVersion: 2 as const,
            authority: "attempt" as const,
          },
          storeFormats: null,
          install: null,
          processMemory: null,
          crossHostMessaging: null,
          sessions: null,
          updatesExternallyManaged: null,
          previousExit: null,
          recordsHub: false,
        }),
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(activateFixture.client);
    scopeOverrides.current = scopeFrom("host-a", activateFixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-restart"),
    );
    const activateDialog = await screen.findByTestId(
      "host-busy-force-defer-dialog",
    );
    // Anchor first: this IS the activation dialog and it IS counting the
    // park's work, so the absence below is about the Defer sentence and not
    // about having found some other dialog.
    expect(activateDialog.textContent).toContain(
      "Restart to finish the update",
    );
    expect(activateDialog.textContent).toContain("Defer to restart later.");
    expect(activateDialog.textContent).not.toContain(PROMISE);

    cleanup();
    resetHostServiceWriteLatchesForTest();
    resetNegotiatedManifests();

    const continueFixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: true,
          busySessionCount: 2,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation: attempt({
            phase: "waiting-for-work",
            execution: "parked",
            targetVersion: "1.6.0",
            busySessionCount: 2,
          }),
          updateTransaction: {
            recordSchemaVersion: 2 as const,
            authority: "attempt" as const,
          },
          storeFormats: null,
          install: null,
          processMemory: null,
          crossHostMessaging: null,
          sessions: null,
          updatesExternallyManaged: null,
          previousExit: null,
          recordsHub: false,
        }),
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(continueFixture.client);
    scopeOverrides.current = scopeFrom("host-a", continueFixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-force-update"),
    );
    const continueDialog = await screen.findByTestId(
      "host-busy-force-defer-dialog",
    );
    expect(continueDialog.textContent).toContain("Finish the update now");
    expect(continueDialog.textContent).toContain(PROMISE);
  });
});

/**
 * H1: the region-retire close must not SPEND the
 * one-shot auto-open.
 *
 * The close rule and the auto-open resolve the same question forty lines
 * apart, and `updates.degrade` is recoverable — `check.sticky` is derived from
 * the latest answer, `installDiscovered` is cleared by refutation, and
 * `UPDATE_CHECK_CLI_RECOVERY_POLL_LANE` re-asks at 5 s so a reinstalled CLI
 * revives the region unprompted. So a retirement that lasts a few seconds was
 * consuming a one-shot that exists for the life of the park.
 */
describe("HostOverviewPanel — a RECOVERABLE region retirement does not spend the one-shot (H1)", () => {
  it("an owned park that arrives while the region is retired auto-opens when the region recovers, and exactly once", async () => {
    // Falsification: restore `gateArmed: anyPending` at
    // `host-overview-panel.tsx`'s `deriveActivationAutoOpen` call and the
    // first `findByTestId` below times out — the dialog was armed and closed
    // in the same render pass while `cli-unavailable` held, `autoOpenedFor`
    // was recorded, and the recovery finds the shot already spent.
    const FIXED_INCARNATION = "fixed-incarnation-h1";
    vi.spyOn(latchStoreModule, "newOverviewIncarnation").mockReturnValue(
      FIXED_INCARNATION,
    );
    // The slot's own half of "otherwise qualifying", set up directly against
    // the store as pin (g) does: this page dispatched a1, and the host has
    // published it at least once (`seen`).
    useHostServiceWriteLatchStore.getState().armUpdateDispatch("host-a", {
      attemptId: "a1",
      incarnation: FIXED_INCARNATION,
    });
    useHostServiceWriteLatchStore
      .getState()
      .observeUpdateDispatchFrame("host-a", {
        attemptId: "a1",
        terminal: false,
      });

    // The RECOVERABLE retirement, through the named path: one
    // `cli-unavailable` check answer retires the region (`check.sticky`), and
    // the next `ok` answer un-retires it. Nothing else about the fixture
    // changes across the transition.
    let checkCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount: 2,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation: attempt({
            attemptId: "a1",
            phase: "waiting-to-activate",
            execution: "parked",
            targetVersion: "1.6.0",
            busySessionCount: 2,
          }),
          updateTransaction: {
            recordSchemaVersion: 2 as const,
            authority: "attempt" as const,
          },
          storeFormats: null,
          install: null,
          processMemory: null,
          crossHostMessaging: null,
          sessions: null,
          updatesExternallyManaged: null,
          previousExit: null,
          recordsHub: false,
        }),
        "host.update.check": () => {
          checkCalls += 1;
          if (checkCalls === 1) {
            return { outcome: "cli-unavailable" as const };
          }
          return {
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: updateCheckManifest("1.6.0"),
          };
        },
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const panel = renderPanel();

    // The park is on screen and the region is retired, so nothing has opened.
    await screen.findByTestId("host-overview-operation-card");
    await waitFor(() => expect(checkCalls).toBeGreaterThan(0));
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();

    // The region recovers: the next check answers `ok`, `check.sticky` clears,
    // and the one shot — held rather than spent — fires.
    await act(async () => {
      await panel.queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope("host-a", "host.update.check"),
      });
    });
    const dialog = await screen.findByTestId("host-busy-force-defer-dialog");
    expect(dialog.textContent).toContain("Restart to finish the update");

    // EXACTLY once: Defer records the shot, and a further recovery pass must
    // not re-open it. This is the half that keeps the fix from turning the
    // one-shot into a modal that returns on every poll.
    fireEvent.click(screen.getByTestId("host-busy-defer"));
    await waitFor(() => {
      expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    });
    await act(async () => {
      await panel.queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope("host-a", "host.update.check"),
      });
    });
    panel.rerender(panelElement(panel.queryClient));
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
  });
});

/**
 * The auto-open is on hold while a catalog answer is in flight
 * (`awaitingAnswer`), and the card's Restart is live through that hold. A
 * manual open there has to spend the one shot: otherwise the answer landing
 * fires it for the same attempt and brings back a dialog the person just
 * deferred.
 */
describe("HostOverviewPanel — a manual activate open during the held gate spends the one-shot", () => {
  it("Restart from the card while the check is in flight, then Defer: the answer landing does not reopen the dialog", async () => {
    // Falsification: drop the `setAutoOpenedFor` write from `openBoundOffer`
    // and the final assertion fails — the check answering releases the gate,
    // `autoOpenedFor` still differs from `a1`, and the auto-open fires.
    const FIXED_INCARNATION = "fixed-incarnation-held-gate";
    vi.spyOn(latchStoreModule, "newOverviewIncarnation").mockReturnValue(
      FIXED_INCARNATION,
    );
    useHostServiceWriteLatchStore.getState().armUpdateDispatch("host-a", {
      attemptId: "a1",
      incarnation: FIXED_INCARNATION,
    });
    useHostServiceWriteLatchStore
      .getState()
      .observeUpdateDispatchFrame("host-a", {
        attemptId: "a1",
        terminal: false,
      });

    const okAnswer = {
      outcome: "ok" as const,
      effectiveIncludePreReleases: false,
      includePreReleasesSource: "stable-default" as const,
      manifest: updateCheckManifest("1.6.0"),
    };
    const heldCheck: { resolve: ((value: typeof okAnswer) => void) | null } = {
      resolve: null,
    };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount: 2,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation: attempt({
            attemptId: "a1",
            phase: "waiting-to-activate",
            execution: "parked",
            targetVersion: "1.6.0",
            busySessionCount: 2,
          }),
          updateTransaction: {
            recordSchemaVersion: 2 as const,
            authority: "attempt" as const,
          },
          storeFormats: null,
          install: null,
          processMemory: null,
          crossHostMessaging: null,
          sessions: null,
          updatesExternallyManaged: null,
          previousExit: null,
          recordsHub: false,
        }),
        // The first ask is held open; every later one answers at once.
        "host.update.check": () =>
          heldCheck.resolve === null
            ? new Promise<typeof okAnswer>((resolve) => {
                heldCheck.resolve = resolve;
              })
            : okAnswer,
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const panel = renderPanel();

    // The park is on screen, the check is in flight, and the gate holds the
    // auto-open: nothing has opened, but the card's Restart is live.
    await screen.findByTestId("host-overview-operation-card");
    await waitFor(() => expect(heldCheck.resolve).not.toBeNull());
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    fireEvent.click(screen.getByTestId("host-overview-operation-restart"));
    await screen.findByTestId("host-busy-force-defer-dialog");

    fireEvent.click(screen.getByTestId("host-busy-defer"));
    await waitFor(() => {
      expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    });

    // The answer lands and the gate releases. The shot was spent by the
    // manual open, so the deferred dialog stays closed.
    act(() => {
      heldCheck.resolve?.(okAnswer);
    });
    await waitFor(() => {
      const checkQueries = panel.queryClient.getQueryCache().findAll({
        queryKey: hostQueryKeys.methodScope("host-a", "host.update.check"),
      });
      expect(checkQueries.length).toBeGreaterThan(0);
      for (const query of checkQueries) {
        expect(query.state.status).toBe("success");
        expect(query.state.fetchStatus).toBe("idle");
      }
    });
    panel.rerender(panelElement(panel.queryClient));
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
  });
});

/**
 * The error path of `host.update.install`, `host.update.activate` and
 * `host.update.continue`.
 *
 * The three verbs share one mutation key and one settle, so each case is
 * parameterized over the call. The latch, the `host.status` refresh and the
 * toast follow `mayHaveReachedHost` on the error the mutation settled.
 *
 * - The request may have reached the host: latch stays armed, `host.status`
 *   is re-read, and the only toast is the watching info line. A plain
 *   `HostTransportFailureError` with no verdict, a marked plain
 *   `HostRpcError` (the session closed, or went fatal, with the request
 *   pending — an unreadable answer is that same plain error), a keyed
 *   `RetryableTransportError`, and an abort after the send.
 * - The request did not reach the host: latch released, no refresh, and
 *   today's toast. An unkeyed `RetryableTransportError`, a transport failure
 *   carrying a verdict, an unmarked host error, an abort before the send,
 *   which stays silent, and a session its caller closed before the request
 *   left. That last one shares the class of an unattested drop; the never-sent
 *   mark is what puts it on this side, so its toast is the pre-send line
 *   under `host-transport-notice`.
 *
 * THE BARRIER is the mutation cache. `onMutate` arms the latch before the
 * request goes out, so "still armed" is true until `onError` has run —
 * `status === "error"` is set after that. A toast is not the barrier: a
 * pre-send abort is silent, and a request that may have reached the host
 * toasts info rather than error.
 */
describe("update dispatch onError — mayHaveReachedHost decides the latch and the toast", () => {
  const WATCHING_TOAST =
    "Couldn't confirm the update started on host-a. Watching for progress.";
  const UNKNOWN_OUTCOME_NOTICE =
    "No reply came back, so this may or may not have gone through.";
  const PRE_SEND_TOAST =
    "That didn't go through — the Traycer host never received it.";
  const START_FAILED_TOAST = "Couldn't start the update.";
  const TERMINAL_VERDICT_TOAST = "Host access was revoked";
  const SIGN_IN_AGAIN_TOAST = "Please sign in again.";
  const HOST_STATUS_KEY = hostQueryKeys.methodScope("host-a", "host.status");

  function latch(): number | null {
    return (
      useHostServiceWriteLatchStore.getState().byHost["host-a"]
        ?.updateInstallAcceptedAt ?? null
    );
  }

  function overviewStatus(input: {
    readonly hostVersion: string;
    readonly busy: boolean;
    readonly busySessionCount: number;
    readonly updateOperation: HostStatusUpdateOperationV2 | null;
  }) {
    return {
      ready: true,
      hostVersion: input.hostVersion,
      protocolVersion: { major: 1, minor: 3 },
      busy: input.busy,
      busySessionCount: input.busySessionCount,
      updateProgress: null,
      busyBreakdown: null,
      updateOperation: input.updateOperation,
      updateTransaction:
        input.updateOperation === null
          ? null
          : {
              recordSchemaVersion: 2 as const,
              authority: "attempt" as const,
            },
      storeFormats: null,
      install: null,
      processMemory: null,
      crossHostMessaging: null,
      sessions: null,
      updatesExternallyManaged: null,
      previousExit: null,
      recordsHub: false,
    };
  }

  type UpdateCall = {
    readonly method:
      | "host.update.install"
      | "host.update.activate"
      | "host.update.continue";
    readonly negotiated: readonly string[];
    readonly hostVersion: string;
    readonly installation: HostGetInstallationInfoResponseV11 | undefined;
    readonly busy: boolean;
    readonly busySessionCount: number;
    readonly updateOperation: HostStatusUpdateOperationV2 | null;
    readonly checkVersion: string;
    readonly armUi: () => Promise<void>;
    readonly commit: () => void;
  };

  const UPDATE_CALLS: readonly UpdateCall[] = [
    {
      method: "host.update.install",
      negotiated: METHODS_WITHOUT_BOUND,
      hostVersion: "1.2.0",
      installation: managedInstallation(installRecord("1.2.0"), null),
      busy: false,
      busySessionCount: 0,
      updateOperation: null,
      checkVersion: "1.3.0",
      armUi: async () => {
        await selectHostOverviewTab("updates");
        await screen.findByRole("button", { name: "Update now" });
      },
      commit: () => {
        fireEvent.click(screen.getByRole("button", { name: "Update now" }));
      },
    },
    {
      method: "host.update.activate",
      negotiated: METHODS_WITH_BOUND,
      hostVersion: "1.5.0",
      installation: undefined,
      busy: false,
      busySessionCount: 2,
      updateOperation: attempt({
        phase: "waiting-to-activate",
        execution: "parked",
        busySessionCount: 2,
      }),
      checkVersion: "1.6.0",
      armUi: async () => {
        fireEvent.click(
          await screen.findByTestId("host-overview-operation-restart"),
        );
        await screen.findByTestId("host-busy-force-defer-dialog");
      },
      commit: () => {
        fireEvent.click(screen.getByTestId("host-busy-force"));
      },
    },
    {
      method: "host.update.continue",
      negotiated: METHODS_WITH_BOUND,
      hostVersion: "1.5.0",
      installation: { status: "unmanaged" as const },
      busy: true,
      busySessionCount: 2,
      updateOperation: attempt({
        phase: "waiting-for-work",
        execution: "parked",
        targetVersion: "1.6.0",
        busySessionCount: 2,
      }),
      checkVersion: "1.6.0",
      armUi: async () => {
        fireEvent.click(
          await screen.findByTestId("host-overview-operation-force-update"),
        );
        await screen.findByTestId("host-busy-force-defer-dialog");
      },
      commit: () => {
        fireEvent.click(screen.getByTestId("host-busy-force"));
      },
    },
  ];

  function failingHandler(
    method: UpdateCall["method"],
    error: HostRpcError,
  ): {
    readonly "host.update.install"?: () => never;
    readonly "host.update.activate"?: () => never;
    readonly "host.update.continue"?: () => never;
  } {
    const fail = (): never => {
      throw error;
    };
    if (method === "host.update.install") {
      return { "host.update.install": fail };
    }
    if (method === "host.update.activate") {
      return { "host.update.activate": fail };
    }
    return { "host.update.continue": fail };
  }

  function unknownOutcomeError(method: string): HostTransportFailureError {
    return new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "socket closed before the response arrived",
      requestId: "req-1",
      method,
      fatalDetails: null,
    });
  }

  function preSendError(method: string): RetryableTransportError {
    return new RetryableTransportError({
      code: "RPC_ERROR",
      message: "Remote session is not ready",
      requestId: "req-1",
      method,
      fatalDetails: null,
      replaySafetyFromKey: false,
    });
  }

  function terminalVerdictError(method: string): HostTransportFailureError {
    // `hostErrorToastMessage` uses `fatalDetails.reason` for this shape, so
    // no fatal code yields the "Couldn't start the update." fallback while
    // the reason is non-empty. Assert the copy it really shows.
    return new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "Remote session is closed",
      requestId: "req-1",
      method,
      fatalDetails: {
        code: "UNAUTHORIZED",
        reason: TERMINAL_VERDICT_TOAST,
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
  }

  function ordinaryHostError(method: string): HostRpcError {
    return new HostRpcError({
      code: "RPC_ERROR",
      message: "host refused the request",
      requestId: "req-1",
      method,
      fatalDetails: null,
    });
  }

  /** Caller `close()` with the request pending. Marked; `fatalDetails` null. */
  function sessionClosedPending(method: string): HostRpcError {
    const error = new HostRpcError({
      code: "RPC_ERROR",
      message: "Remote session closed",
      requestId: "session-close",
      method,
      fatalDetails: null,
    });
    markMayHaveReachedHost(error);
    return error;
  }

  /**
   * Session went fatal with the request pending. `code` is the fatal's own
   * `UNAUTHORIZED`, so a failure toast would be the sign-in line.
   */
  function sessionFatalPending(method: string): HostRpcError {
    const error = new HostRpcError({
      code: "UNAUTHORIZED",
      message: TERMINAL_VERDICT_TOAST,
      requestId: "session-fatal",
      method,
      fatalDetails: {
        code: "UNAUTHORIZED",
        reason: TERMINAL_VERDICT_TOAST,
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
    markMayHaveReachedHost(error);
    return error;
  }

  /** A keyed request dropped after it was sent. */
  function keyedSentError(method: string): RetryableTransportError {
    return new RetryableTransportError({
      code: "RPC_ERROR",
      message: "Remote session dropped before the response arrived",
      requestId: "req-1",
      method,
      fatalDetails: null,
      replaySafetyFromKey: true,
    });
  }

  function dispatchedAbort(method: string): HostRequestAbortedError {
    return new HostRequestAbortedError({
      message: "authority replaced after send",
      requestId: "req-abort-dispatched",
      method,
      mayHaveDispatched: true,
    });
  }

  /**
   * Caller `close()` before the request left. Same class and fields as an
   * unattested drop; the never-sent mark is what says it did not leave.
   */
  function closedBeforeSend(method: string): HostTransportFailureError {
    const error = new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "Remote session is closed",
      requestId: "req-1",
      method,
      fatalDetails: null,
    });
    markNeverSent(error);
    return error;
  }

  function preSendAbort(method: string): HostRequestAbortedError {
    return new HostRequestAbortedError({
      message: "authority replaced before send",
      requestId: "req-abort-presend",
      method,
      mayHaveDispatched: false,
    });
  }

  function raisedToastMessages(): readonly string[] {
    const from = (calls: readonly unknown[][]): string[] =>
      calls
        .map((entry) => entry[0])
        .filter((message): message is string => typeof message === "string");
    return [
      ...from(vi.mocked(toast).mock.calls),
      ...from(vi.mocked(toast.info).mock.calls),
      ...from(vi.mocked(toast.error).mock.calls),
      ...from(vi.mocked(reportableErrorToast).mock.calls),
    ];
  }

  function queryKeyOfInvalidation(
    args: readonly unknown[],
  ): readonly unknown[] | null {
    const filters = args[0];
    if (typeof filters !== "object" || filters === null) return null;
    if (!("queryKey" in filters)) return null;
    const queryKey = Reflect.get(filters, "queryKey");
    return Array.isArray(queryKey) ? queryKey : null;
  }

  function invalidatedHostStatus(
    spy: { readonly mock: { readonly calls: readonly unknown[][] } },
    from: number,
  ): boolean {
    return spy.mock.calls.slice(from).some((args) => {
      const queryKey = queryKeyOfInvalidation(args);
      if (queryKey === null) return false;
      return HOST_STATUS_KEY.every((part, index) => queryKey[index] === part);
    });
  }

  async function dispatchAndSettle(
    call: UpdateCall,
    error: HostRpcError,
  ): Promise<{
    readonly settledError: unknown;
    readonly hostStatusInvalidatedAfterDispatch: boolean;
    readonly statusCalls: () => number;
    readonly statusCallsBeforeDispatch: number;
  }> {
    const status = { count: 0 };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: call.hostVersion,
      ...(call.installation === undefined
        ? {}
        : { installation: call.installation }),
      overrideHandlers: {
        "host.status": () => {
          status.count += 1;
          return overviewStatus({
            hostVersion: call.hostVersion,
            busy: call.busy,
            busySessionCount: call.busySessionCount,
            updateOperation: call.updateOperation,
          });
        },
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest(call.checkVersion),
        }),
        ...failingHandler(call.method, error),
      },
    });
    record("host-a", call.negotiated);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const panel = renderPanel();
    const invalidateSpy = vi.spyOn(panel.queryClient, "invalidateQueries");
    await call.armUi();
    const statusCallsBeforeDispatch = status.count;
    const invalidationsBefore = invalidateSpy.mock.calls.length;
    call.commit();

    // THE BARRIER. `onMutate` arms the latch before the request goes out, so
    // latch/toast assertions only count after the hook-level `onError` has
    // run. All three update dispatches share this mutation key.
    await waitFor(() => {
      expect(
        panel.queryClient
          .getMutationCache()
          .getAll()
          .some(
            (mutation) =>
              mutation.options.mutationKey?.[0] === "host.update.install" &&
              mutation.state.status === "error",
          ),
      ).toBe(true);
    });
    const settled = panel.queryClient
      .getMutationCache()
      .getAll()
      .find(
        (mutation) =>
          mutation.options.mutationKey?.[0] === "host.update.install" &&
          mutation.state.status === "error",
      );
    return {
      settledError: settled?.state.error,
      hostStatusInvalidatedAfterDispatch: invalidatedHostStatus(
        invalidateSpy,
        invalidationsBefore,
      ),
      statusCalls: () => status.count,
      statusCallsBeforeDispatch,
    };
  }

  function expectDeliveredClass(settled: unknown, thrown: HostRpcError): void {
    // The mock restamps `HostTransportFailureError` / `RetryableTransportError`
    // / `HostRpcError` into a new instance of the same class (fields kept).
    // The reached-host mark is copied onto it. A cause that reads as not
    // reached only because of the never-sent mark is marked never-sent again,
    // since the new object would otherwise read as an unattested drop.
    // `HostRequestAbortedError` is thrown unchanged.
    expect(settled).toBeInstanceOf(thrown.constructor);
    if (settled instanceof HostRpcError) {
      expect(settled.code).toBe(thrown.code);
      expect(settled.message).toBe(thrown.message);
      expect(settled.fatalDetails).toEqual(thrown.fatalDetails);
    }
    if (thrown instanceof RetryableTransportError) {
      expect(settled).toBeInstanceOf(RetryableTransportError);
      expect(
        settled instanceof RetryableTransportError &&
          settled.replaySafetyFromKey === thrown.replaySafetyFromKey,
      ).toBe(true);
    }
    if (thrown instanceof HostRequestAbortedError) {
      expect(settled).toBe(thrown);
    }
  }

  async function expectUnknownDispatch(call: UpdateCall, thrown: HostRpcError) {
    const result = await dispatchAndSettle(call, thrown);
    expectDeliveredClass(result.settledError, thrown);
    // The settled error, after the mock's restamp, still reads as reached.
    expect(mayHaveReachedHost(result.settledError)).toBe(true);
    expect(latch()).not.toBeNull();
    expect(toast.info).toHaveBeenCalledWith(WATCHING_TOAST);
    expect(raisedToastMessages()).not.toContain(START_FAILED_TOAST);
    expect(raisedToastMessages()).not.toContain(UNKNOWN_OUTCOME_NOTICE);
    expect(raisedToastMessages()).not.toContain(TERMINAL_VERDICT_TOAST);
    expect(raisedToastMessages()).not.toContain(SIGN_IN_AGAIN_TOAST);
    expect(raisedToastMessages()).not.toContain(PRE_SEND_TOAST);
    expect(vi.mocked(reportableErrorToast).mock.calls).toEqual([]);
    expect(vi.mocked(toast.error).mock.calls).toEqual([]);
    expect(result.hostStatusInvalidatedAfterDispatch).toBe(true);
    await waitFor(() => {
      expect(result.statusCalls()).toBeGreaterThan(
        result.statusCallsBeforeDispatch,
      );
    });
  }

  for (const call of UPDATE_CALLS) {
    it(`${call.method} — unknown outcome: watching toast, latch armed, host.status re-read`, async () => {
      await expectUnknownDispatch(call, unknownOutcomeError(call.method));
    });

    it(`${call.method} — session closed with the request pending: watching toast, latch armed, host.status re-read`, async () => {
      await expectUnknownDispatch(call, sessionClosedPending(call.method));
    });

    it(`${call.method} — session fatal with the request pending: watching toast, latch armed, host.status re-read`, async () => {
      await expectUnknownDispatch(call, sessionFatalPending(call.method));
    });

    it(`${call.method} — keyed retry after send: watching toast, latch armed, host.status re-read`, async () => {
      await expectUnknownDispatch(call, keyedSentError(call.method));
    });

    it(`${call.method} — pre-send RetryableTransportError: latch released, never-received toast`, async () => {
      const thrown = preSendError(call.method);
      const result = await dispatchAndSettle(call, thrown);
      expectDeliveredClass(result.settledError, thrown);
      expect(mayHaveReachedHost(result.settledError)).toBe(false);
      expect(latch()).toBeNull();
      expect(toast).toHaveBeenCalledWith(PRE_SEND_TOAST, {
        id: "host-transport-notice",
      });
      expect(raisedToastMessages()).not.toContain(WATCHING_TOAST);
      expect(raisedToastMessages()).not.toContain(START_FAILED_TOAST);
      expect(result.hostStatusInvalidatedAfterDispatch).toBe(false);
    });

    it(`${call.method} — terminal verdict: latch released, reportable toast`, async () => {
      const thrown = terminalVerdictError(call.method);
      const result = await dispatchAndSettle(call, thrown);
      expectDeliveredClass(result.settledError, thrown);
      expect(mayHaveReachedHost(result.settledError)).toBe(false);
      expect(latch()).toBeNull();
      expect(vi.mocked(reportableErrorToast).mock.calls[0]?.[0]).toBe(
        TERMINAL_VERDICT_TOAST,
      );
      expect(raisedToastMessages()).not.toContain(WATCHING_TOAST);
      expect(raisedToastMessages()).not.toContain(UNKNOWN_OUTCOME_NOTICE);
      expect(result.hostStatusInvalidatedAfterDispatch).toBe(false);
    });

    it(`${call.method} — ordinary host error: latch released, couldn't-start toast`, async () => {
      const thrown = ordinaryHostError(call.method);
      const result = await dispatchAndSettle(call, thrown);
      expectDeliveredClass(result.settledError, thrown);
      expect(mayHaveReachedHost(result.settledError)).toBe(false);
      expect(result.settledError).not.toBeInstanceOf(HostTransportFailureError);
      expect(latch()).toBeNull();
      const expected =
        call.method === "host.update.install"
          ? `${START_FAILED_TOAST} host refused the request`
          : START_FAILED_TOAST;
      expect(vi.mocked(reportableErrorToast).mock.calls[0]?.[0]).toBe(expected);
      expect(raisedToastMessages()).not.toContain(WATCHING_TOAST);
      expect(result.hostStatusInvalidatedAfterDispatch).toBe(false);
    });

    it(`${call.method} — dispatched abort: watching toast, latch armed, host.status re-read`, async () => {
      await expectUnknownDispatch(call, dispatchedAbort(call.method));
    });

    it(`${call.method} — session closed before the request left: latch released, no refresh, never-received toast`, async () => {
      const thrown = closedBeforeSend(call.method);
      const result = await dispatchAndSettle(call, thrown);
      expectDeliveredClass(result.settledError, thrown);
      expect(mayHaveReachedHost(result.settledError)).toBe(false);
      expect(latch()).toBeNull();
      expect(toast).toHaveBeenCalledWith(PRE_SEND_TOAST, {
        id: "host-transport-notice",
      });
      expect(raisedToastMessages()).not.toContain(WATCHING_TOAST);
      expect(raisedToastMessages()).not.toContain(UNKNOWN_OUTCOME_NOTICE);
      expect(result.hostStatusInvalidatedAfterDispatch).toBe(false);
      expect(result.statusCalls()).toBe(result.statusCallsBeforeDispatch);
    });

    it(`${call.method} — pre-send abort: latch released, no refresh, silent`, async () => {
      const thrown = preSendAbort(call.method);
      const result = await dispatchAndSettle(call, thrown);
      expectDeliveredClass(result.settledError, thrown);
      expect(mayHaveReachedHost(result.settledError)).toBe(false);
      expect(latch()).toBeNull();
      expect(result.hostStatusInvalidatedAfterDispatch).toBe(false);
      expect(raisedToastMessages()).toEqual([]);
    });
  }
});

/**
 * Pin (4): the reason vocabularies are PARTITIONED, one partition per wire field.
 *
 * The protocol owns two tuples because the two fields are different layers, and
 * a single list over both would have demanded copy in this arm for reasons that
 * arrive on the other one. Each partition below is over ITS OWN field's tuple.
 *
 * ## Two buckets, exhaustive, and why there is no third
 *
 * Every member is either RENDERED (its own sentence) or DIAGNOSTIC-ONLY (the
 * generic sentence, naming the raw reason). A member in neither is a failure:
 * that is the whole point — a reason added upstream reddens here and forces a
 * DECISION, rather than silently reaching a user as a raw string.
 *
 * An arm per reason was considered and would be a regression. For several of
 * these the raw string IS the content — `record-fail-closed` is minted when the
 * attempt record cannot be decoded at all, so copy written over it would
 * replace the one fact a support thread needs with a paraphrase carrying less
 * information (ea8ce20c's argument, and the reason the escape hatch is a
 * requirement rather than a concession). So the diagnostic bucket carries a
 * per-entry justification and the pin checks placement, not coverage.
 *
 * ## The fallback is mandatory, not incidental
 *
 * `dispatch-indeterminate.reason` is an OPEN field: `refusedAckReason` mints
 * `refused-<any CLI error code>` and the host echoes it verbatim, so the tuple
 * enumerates only the reasons minted BY NAME. A `default`-less switch over it
 * would certify a falsehood. The generated-refusal row below is the pin on
 * that, and deleting the generic arm reddens it.
 */
describe("HostOverviewPanel — reason vocabularies are partitioned per wire field (pin 4)", () => {
  const genericIndeterminate = (reason: string): string =>
    `Couldn't confirm the update started on host-a: ${reason}. Watching for progress.`;

  /** Members of the indeterminate tuple this page gives their own sentence. */
  const RENDERED_INDETERMINATE: ReadonlySet<string> = new Set([
    "refused-attempt-gone",
    "refused-attempt-moved",
    "refused-unverifiable",
    "recovered-complete",
    "recovered-failed",
  ]);

  /**
   * Members deliberately left to the diagnostic sentence, each with the reason
   * that decision is right for THAT member. Cite the producer, so the next
   * reader can check the justification against the code that mints it.
   */
  const DIAGNOSTIC_ONLY_INDETERMINATE: ReadonlyMap<string, string> = new Map([
    [
      "externally-managed",
      "The page already reports this condition through the STICKY `externally-managed` degrade, which persists while a toast does not. A sentence here would be a second, weaker narration of a state the page is already showing.",
    ],
    [
      "record-fail-closed",
      "Minted when the attempt record cannot be decoded (`update-run.ts:931`), so the raw reason IS the whole content. Copy over it would replace the one fact a support thread needs with a paraphrase that knows less.",
    ],
    [
      "ack-timeout",
      "The host's own bounded wait elapsed with no ACK naming this dispatch. The generic sentence already says the right thing — it could not be confirmed, and it is still being watched — and the token is what distinguishes this from the other two wait outcomes.",
    ],
    [
      "child-exited-before-ack",
      "As `ack-timeout`: a dispatcher wait outcome whose token is the diagnostic. The user's next action is identical for all three, so three sentences would differ only in wording.",
    ],
    [
      "attempt-record-invalid",
      "An ACK was present and unreadable. Same class as `record-fail-closed` — undecodable evidence, where a paraphrase discards the only distinguishing fact.",
    ],
    [
      "refused-unprintable",
      "The host refuses to repeat an ACK reason outside the grammar. Rendering copy for it would be this page inventing a description of a string the HOST declined to pass on.",
    ],
    [
      "unnamed-attempt",
      "A projection said `accepted` for a bound method with no attempt id — an internal inconsistency with no user-facing remedy, where the token is the bug report.",
    ],
  ]);

  /**
   * The `cli-failed` arm's partition, over the CLOSED tuple.
   *
   * Closed, unlike the indeterminate field: every member is host-minted by name,
   * so no fallback row is needed here to be honest — though the arm keeps its
   * generic sentence, because a host newer than this client is still a thing
   * that can happen and the type is not a wire guarantee.
   */
  const RENDERED_CLI_FAILED: ReadonlySet<string> = new Set([
    "cli-too-old",
    "setup-not-finished",
  ]);

  const DIAGNOSTIC_ONLY_CLI_FAILED: ReadonlyMap<string, string> = new Map([
    [
      "cli-unavailable",
      "Names the same condition the page already reports through the sticky `cli-unavailable` degrade. The generic sentence — the CLI could not complete the request, plus the token — is the right level for a toast sitting beside a persistent banner that says more.",
    ],
    [
      // Stated as asked rather than defaulted: this is the one member the
      // brief left to me. Copy would replace a distinguishing token with a
      // paraphrase of the sentence already printed above it.
      "spawn-failed",
      "The helper process did not start. The user's remedy is identical to any other CLI failure, so a bespoke sentence would differ from the generic one only in wording — while the raw token is exactly what tells a support thread this was a spawn rather than a run failure.",
    ],
  ]);

  it("(n) every known indeterminate reason is either rendered or reasoned-diagnostic, and the two buckets are exhaustive and disjoint", () => {
    const rendered = [...RENDERED_INDETERMINATE];
    const diagnostic = [...DIAGNOSTIC_ONLY_INDETERMINATE.keys()];

    // Asserted first: a member in NEITHER bucket is the regression this pin
    // exists for — a reason added upstream that reaches a user as a raw string
    // because nobody decided what to do with it.
    const placed = new Set([...rendered, ...diagnostic]);
    expect(
      HOST_UPDATE_KNOWN_INDETERMINATE_DISPATCH_REASONS.filter(
        (reason) => !placed.has(reason),
      ),
    ).toEqual([]);

    // And disjoint: a member in BOTH would make the behavioural rows below
    // contradict each other rather than fail.
    expect(
      rendered.filter((r) => DIAGNOSTIC_ONLY_INDETERMINATE.has(r)),
    ).toEqual([]);
    // Neither bucket may name something the tuple does not: that is how a
    // member RETIRED upstream leaves a dead entry here.
    const known = new Set<string>(
      HOST_UPDATE_KNOWN_INDETERMINATE_DISPATCH_REASONS,
    );
    expect([...placed].filter((r) => !known.has(r))).toEqual([]);
    // Every diagnostic entry states WHY, which is what keeps the bucket from
    // becoming a place to put reasons nobody looked at.
    for (const [reason, why] of DIAGNOSTIC_ONLY_INDETERMINATE) {
      expect(why.length, `${reason} needs a stated reason`).toBeGreaterThan(40);
    }
  });

  it("(n2) every cli-failed reason is placed, and those buckets are exhaustive and disjoint too", () => {
    const placed = new Set([
      ...RENDERED_CLI_FAILED,
      ...DIAGNOSTIC_ONLY_CLI_FAILED.keys(),
    ]);
    expect(
      HOST_UPDATE_CLI_FAILED_REASONS.filter((reason) => !placed.has(reason)),
    ).toEqual([]);
    expect(
      [...RENDERED_CLI_FAILED].filter((r) => DIAGNOSTIC_ONLY_CLI_FAILED.has(r)),
    ).toEqual([]);
    const known = new Set<string>(HOST_UPDATE_CLI_FAILED_REASONS);
    expect([...placed].filter((r) => !known.has(r))).toEqual([]);
    for (const [reason, why] of DIAGNOSTIC_ONLY_CLI_FAILED) {
      expect(why.length, `${reason} needs a stated reason`).toBeGreaterThan(40);
    }
  });

  it("(n3) the two tuples share no member, so each arm's partition is over its own field", () => {
    const cliFailed = new Set<string>(HOST_UPDATE_CLI_FAILED_REASONS);
    // If these ever overlap, "pick the tuple by the arm" stops being a rule and
    // a reason could be rendered on one arm and diagnostic on the other.
    expect(
      HOST_UPDATE_KNOWN_INDETERMINATE_DISPATCH_REASONS.filter((reason) =>
        cliFailed.has(reason),
      ),
    ).toEqual([]);
  });

  it("(n4) each bucket behaves as its placement claims, and an OPEN-field reason falls to the generic sentence", async () => {
    const rows: ReadonlyArray<{
      readonly reason: string;
      readonly generic: boolean;
    }> = [
      ...[...RENDERED_INDETERMINATE].map((reason) => ({
        reason,
        generic: false,
      })),
      ...[...DIAGNOSTIC_ONLY_INDETERMINATE.keys()].map((reason) => ({
        reason,
        generic: true,
      })),
      // The OPEN half of the field. `refused-e-*` is generated from a CLI error
      // code and can never be enumerated, so it MUST reach the generic arm
      // carrying its raw string. Deleting that arm reddens this row.
      { reason: "refused-e-something-new", generic: true },
    ];

    for (const row of rows) {
      const fixture = buildOverviewHostFixture({
        hostId: "host-a",
        isLocalMachine: true,
        overrideHandlers: {
          "host.update.check": () => ({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: updateCheckManifest("1.6.0"),
          }),
          "host.update.install": () => ({
            outcome: "dispatch-indeterminate" as const,
            reason: row.reason,
          }),
        },
      });
      record("host-a", METHODS_WITH_BOUND);
      hostBindingMock.current = bindingWith(fixture.client);
      scopeOverrides.current = scopeFrom("host-a", fixture);
      renderPanel();
      await selectHostOverviewTab("updates");

      fireEvent.click(
        await screen.findByRole("button", { name: "Update now" }),
      );
      await waitFor(() => {
        expect(vi.mocked(toast.info).mock.calls.length).toBeGreaterThan(0);
      });
      const message = vi.mocked(toast.info).mock.calls.at(-1)?.[0];
      expect(
        message === genericIndeterminate(row.reason),
        `${row.reason} should ${row.generic ? "" : "NOT "}use the generic sentence`,
      ).toBe(row.generic);

      cleanup();
      resetHostServiceWriteLatchesForTest();
      resetNegotiatedManifests();
      scopeOverrides.current = {};
      hostBindingMock.current = null;
      vi.clearAllMocks();
    }
  });
});

describe("HostOverviewPanel — settings source row", () => {
  it("mounts the settings source row for the host the picker names", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    const section = await screen.findByTestId("host-settings-source");
    expect(section.getAttribute("data-host-id")).toBe("host-a");
  });
});

describe("HostOverviewPanel — policy verdict gates Force offers", () => {
  it("withholds staged Force update while a team sandbox route is unknown", async () => {
    const { fixture } = stagedWaitFixture();
    record("host-a", METHODS_WITHOUT_BOUND);
    const directory = bindingWithMutableEntry(
      fixture.client,
      sandboxHostEntry("host-a", { id: "team-a", name: "Alpha" }),
    );
    hostBindingMock.current = directory.binding;
    scopeOverrides.current = scopeFrom("host-a", fixture);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user" },
    });
    renderPanel();

    await screen.findByTestId("host-overview-operation-card");
    expect(
      screen.queryByTestId("host-overview-operation-force-update"),
    ).toBeNull();
    expect(directory.binding.auth.listSandboxes).toHaveBeenCalled();
  });

  it("withholds the parked continuation Force while a team sandbox route is unknown", async () => {
    const { fixture, continueCalls } = parkedContinuationFixture();
    record("host-a", METHODS_WITH_BOUND);
    const directory = bindingWithMutableEntry(
      fixture.client,
      sandboxHostEntry("host-a", { id: "team-a", name: "Alpha" }),
    );
    hostBindingMock.current = directory.binding;
    scopeOverrides.current = scopeFrom("host-a", fixture);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user" },
    });
    renderPanel();

    await screen.findByTestId("host-overview-operation-phase");
    expect(
      screen.queryByTestId("host-overview-operation-force-update"),
    ).toBeNull();
    expect(directory.binding.auth.listSandboxes).toHaveBeenCalled();
    expect(continueCalls).toEqual([]);
  });

  it("closes staged Force confirmation when the policy route becomes unknown", async () => {
    const { fixture, installCalls } = stagedWaitFixture();
    const directory = bindingWithMutableEntry(fixture.client, null);
    record("host-a", METHODS_WITHOUT_BOUND);
    hostBindingMock.current = directory.binding;
    scopeOverrides.current = scopeFrom("host-a", fixture);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user" },
    });
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-force-update"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");
    act(() => {
      directory.setEntry(
        sandboxHostEntry("host-a", { id: "team-a", name: "Alpha" }),
      );
    });

    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    expect(installCalls).toEqual([]);
  });

  it("closes a bound continuation offer when the policy route becomes unknown", async () => {
    const { fixture, continueCalls } = parkedContinuationFixture();
    const directory = bindingWithMutableEntry(fixture.client, null);
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = directory.binding;
    scopeOverrides.current = scopeFrom("host-a", fixture);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user" },
    });
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-force-update"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");
    act(() => {
      directory.setEntry(
        sandboxHostEntry("host-a", { id: "team-a", name: "Alpha" }),
      );
    });

    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    expect(continueCalls).toEqual([]);
  });
});
