import {
  cleanupBoundDispatchFixture,
  scopeOverrides,
  hostBindingMock,
  METHODS_WITH_BOUND,
  METHODS_WITHOUT_BOUND,
  record,
  scopeFrom,
  bindingWith,
  panelElement,
  renderPanel,
  attempt,
  sequencePinOperation,
  ackRaceOperation,
  installRecord,
  stagedRecord,
  managedInstallation,
  restartMenuButton,
} from "@/components/settings/panels/__tests__/host-overview-bound-dispatch-fixture";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { HostStatusUpdateOperationV2 } from "@traycer/protocol/host/status/index";
import { STALE_ATTEMPT_CLOSED_SUFFIX } from "@traycer/protocol/config/host-update-ack-reason";
import { hostQueryKeys } from "@/lib/query-keys";
import type { BoundDispatchResponse } from "@/components/settings/panels/host-overview-rpc";
import {
  resetHostServiceWriteLatchesForTest,
  useHostServiceWriteLatchStore,
} from "@/components/settings/panels/host-service-write-latch-store";
import * as latchStoreModule from "@/components/settings/panels/host-service-write-latch-store";
import {
  buildOverviewHostFixture,
  selectHostOverviewTab,
  updateCheckManifest,
} from "@/components/settings/panels/__tests__/host-overview-test-support";

afterEach(cleanupBoundDispatchFixture);

describe("HostOverviewPanel — bound-dispatch sequence: accept, park, auto-open, Defer, Restart (a/b/c)", () => {
  it("accepted a1 -> preparing (latch released) -> waiting-to-activate a1 opens the dialog with no click; Defer keeps it closed on the next identical poll; the card's Restart reopens it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let phase: "idle" | "preparing" | "parked" = "idle";
    const activateCalls: unknown[] = [];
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
          // Preparing frames need the coarse updating marker to release
          // updateInstallAcceptedAt.
          updateProgress:
            phase === "preparing"
              ? { state: "updating" as const, error: null }
              : null,
          busyBreakdown: null,
          updateOperation: sequencePinOperation(phase),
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
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest("1.6.0"),
        }),
        "host.update.install": () => {
          phase = "preparing";
          return { outcome: "accepted" as const, attemptId: "a1" };
        },
        "host.update.activate": (req) => {
          activateCalls.push(req);
          return { outcome: "accepted" as const, attemptId: "a1" };
        },
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await screen.findByRole("button", { name: "Update now" }));
    // (a), first half: the preparing frames release the accepted latch and
    // the page keeps polling — no dialog yet, nothing parked.
    await vi.advanceTimersByTimeAsync(11_000);
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toContain("Preparing");
    });
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();

    phase = "parked";
    await vi.advanceTimersByTimeAsync(11_000);
    await screen.findByTestId("host-busy-force-defer-dialog");

    // Defer leaves a1 marked as already opened across later polls.
    fireEvent.click(screen.getByTestId("host-busy-defer"));
    await waitFor(() => {
      expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    });
    await vi.advanceTimersByTimeAsync(11_000);
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();

    // Manual Restart sets autoOpenedFor without checking it.
    fireEvent.click(screen.getByTestId("host-overview-operation-restart"));
    await screen.findByTestId("host-busy-force-defer-dialog");

    fireEvent.click(screen.getByTestId("host-busy-force"));
    await waitFor(() => {
      expect(activateCalls).toEqual([
        // `sequence: 4`, not the `1` this attempt was `preparing` at: the
        // dialog was opened from the PARKED frame, and the position sent is
        // the one the confirmation was rendered from. That the two differ in
        // this fixture is what makes the assertion meaningful — a payload
        // built from the first frame seen, or from a default, reads `1`.
        {
          attemptId: "a1",
          force: true,
          expected: { generation: 1, sequence: 4 },
        },
      ]);
    });
  });
});

describe("HostOverviewPanel — dispatch ownership: ACK racing the cache, an un-owned park, and already-updating (d/e/f)", () => {
  it("(d) an ACK for a1 while host.status still reports a DIFFERENT attempt (a0) keeps the slot — the dialog opens once a1 is later seen parked", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Until the page sees a1, a cached a0 cannot disown it.
    //
    // Starts `idle` so `host.status` reports nothing active — a live a0
    // attempt from the very first render would hold the lifecycle gate and
    // DISABLE "Update now" before this test ever gets to click it. `a0` only
    // appears in the poll AFTER the dispatch, standing in for the ordinary
    // race between an accept and a `staleTime`-cached read of a DIFFERENT,
    // pre-existing attempt.
    let phase: "idle" | "a0" | "a1-parked" = "idle";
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
          // Releases the accepted latch the moment a0 is observed, exactly
          // as the (a) sequence's own preparing frames do — otherwise
          // `updateGatePending` stays true for the full 60s bounded timer
          // and `deriveActivationAutoOpen`'s `gateArmed` check refuses the
          // eventual a1 park regardless of the slot.
          updateProgress:
            phase === "a0" ? { state: "updating" as const, error: null } : null,
          busyBreakdown: null,
          updateOperation: ackRaceOperation(phase),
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
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest("1.6.0"),
        }),
        "host.update.install": () => {
          phase = "a0";
          return { outcome: "accepted" as const, attemptId: "a1" };
        },
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await screen.findByRole("button", { name: "Update now" }));
    await waitFor(() => {
      expect(
        useHostServiceWriteLatchStore.getState().byHost["host-a"]
          ?.updateDispatch,
      ).not.toBeNull();
    });
    // Two polls still serving a0 — the slot (attemptId a1, seen:false) must
    // survive both, since a0 is "old news" until a1 is seen.
    await vi.advanceTimersByTimeAsync(11_000);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();

    phase = "a1-parked";
    await vi.advanceTimersByTimeAsync(11_000);
    await screen.findByTestId("host-busy-force-defer-dialog");
  });

  it("(e) a park for an attempt this page never dispatched (b2) opens no dialog", async () => {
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
            attemptId: "b2",
            phase: "waiting-to-activate",
            execution: "parked",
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
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // A park already present on load belongs to no dispatch by this page.
    await screen.findByTestId("host-overview-operation-phase");
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
  });

  it("(f) already-updating {attemptId: a1} records no slot — a1 later parking still opens nothing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let phase: "idle" | "a1-parked" = "idle";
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
          updateOperation:
            phase === "idle"
              ? { kind: "none" as const }
              : attempt({
                  attemptId: "a1",
                  phase: "waiting-to-activate",
                  execution: "parked",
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
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest("1.6.0"),
        }),
        "host.update.install": () => ({
          outcome: "already-updating" as const,
          attemptId: null,
        }),
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await screen.findByRole("button", { name: "Update now" }));
    await waitFor(() => {
      expect(
        useHostServiceWriteLatchStore.getState().byHost["host-a"]
          ?.updateDispatch ?? null,
      ).toBeNull();
    });

    // a1 later parks anyway (someone else's dispatch, or a pre-existing
    // park) — with no slot recorded for it, nothing opens.
    phase = "a1-parked";
    await vi.advanceTimersByTimeAsync(11_000);
    await screen.findByTestId("host-overview-operation-phase");
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
  });
});

describe("HostOverviewPanel — dispatch ownership: unusable scope and unmount-before-settle (g/h)", () => {
  it("(g) an otherwise-qualifying slot (seen, matching incarnation) opens nothing while the scope is unreachable", async () => {
    // Pin the incarnation so the seeded slot belongs to this mount.
    // This checks the combined outcome. Unusable scopes also disable
    // host.status, and local records can only show restarting or unknown.
    // Neither can supply the parked view needed to isolate the usable guard.
    const FIXED_INCARNATION = "fixed-incarnation-g";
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
    expect(
      useHostServiceWriteLatchStore.getState().byHost["host-a"]?.updateDispatch
        ?.seen,
    ).toBe(true);

    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => {
          throw new Error("host unreachable — no live route in this fixture");
        },
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = {
      ...scopeFrom("host-a", fixture),
      status: "unreachable",
    };
    renderPanel();

    await screen.findByTestId("host-overview-edit-name").catch(() => {
      // An unreachable scope withdraws the header entirely — absence here is
      // itself part of what this pin proves, so a missing element is not an
      // error to surface, only a fact to not wait forever on.
    });
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
  });

  it("(h) unmounting before host.update.install settles, then remounting: no auto-open, the latch still settles, the reads still invalidate, and Restart still works", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    interface AcceptedInstallResponse {
      readonly outcome: "accepted";
      readonly attemptId: string;
    }
    const deferredInstall: {
      resolve: ((value: AcceptedInstallResponse) => void) | null;
    } = { resolve: null };
    const install = new Promise<AcceptedInstallResponse>((resolve) => {
      deferredInstall.resolve = resolve;
    });
    let phase: "idle" | "preparing" = "idle";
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
          updateProgress:
            phase === "preparing"
              ? { state: "updating" as const, error: null }
              : null,
          busyBreakdown: null,
          updateOperation:
            phase === "idle" ? { kind: "none" as const } : attempt({}),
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
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest("1.6.0"),
        }),
        "host.update.install": () => install,
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    // Keep the status and installation queries cached across unmount so the
    // late response can invalidate them. The usual gcTime of zero evicts them.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const firstMount = render(panelElement(queryClient));
    await selectHostOverviewTab("updates");

    fireEvent.click(await screen.findByRole("button", { name: "Update now" }));
    firstMount.unmount();

    // Settlement and invalidation must survive a retired mount.
    phase = "preparing";
    deferredInstall.resolve?.({ outcome: "accepted", attemptId: "a1" });
    await waitFor(() => {
      const statusQueries = queryClient.getQueryCache().findAll({
        queryKey: hostQueryKeys.methodScope("host-a", "host.status"),
      });
      expect(statusQueries.some((query) => query.state.isInvalidated)).toBe(
        true,
      );
    });

    // Unmount retires the incarnation, so the late ACK cannot claim the slot.
    expect(
      useHostServiceWriteLatchStore.getState().byHost["host-a"]
        ?.updateDispatch ?? null,
    ).toBeNull();

    // Remount over the SAME query client — a fresh incarnation, the same
    // cache. No auto-open: the slot the first mount would have owned was
    // never armed.
    render(panelElement(queryClient));
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-phase").textContent,
      ).toContain("Preparing");
    });
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();

    // The latch itself settles on the remount's own effect (a fresh
    // `updating` frame releases it — see `host-overview-panel.tsx`).
    await waitFor(() => {
      expect(
        useHostServiceWriteLatchStore.getState().byHost["host-a"]
          ?.updateInstallAcceptedAt ?? null,
      ).toBeNull();
    });

    // Return to idle to release the lifecycle gate before checking Restart.
    phase = "idle";
    await vi.advanceTimersByTimeAsync(11_000);
    await waitFor(async () => {
      expect(
        (await screen.findByTestId("host-overview-edit-name")).hasAttribute(
          "disabled",
        ),
      ).toBe(false);
    });
    fireEvent.click(await restartMenuButton());
    await screen.findByTestId("confirm-destructive-dialog");
  });
});

describe("HostOverviewPanel — an accepted host-service deregister clears the dispatch slot (cold review C, F2)", () => {
  it("clears the slot, so a re-register under the same hostId does not inherit the removed service's activation offer", async () => {
    // Re-registration reuses hostId. Clear ownership on accepted deregistration
    // so the new service cannot inherit an activation offer.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Four phases, and the middle two are what make the page ANSWERABLE when
    // the deregister is clicked. `preparing` carries the coarse marker that
    // releases the accepted latch and flips the slot's `seen`; `quiet` then
    // reports `{kind: "none"}`, which drops the lifecycle gate — an active
    // attempt disables the service controls, exactly as it should — while
    // deliberately PRESERVING the slot, since a frame naming no attempt is not
    // a different attempt (`nextDispatchSlot`). So by the deregister the slot
    // is armed, seen, and the only thing standing between this page and an
    // auto-open is the clear under test.
    let phase: "idle" | "preparing" | "quiet" | "parked" = "idle";
    const statusOperation = (): HostStatusUpdateOperationV2 => {
      if (phase === "quiet") return { kind: "none" };
      return sequencePinOperation(phase);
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
          updateProgress:
            phase === "preparing"
              ? { state: "updating" as const, error: null }
              : null,
          busyBreakdown: null,
          updateOperation: statusOperation(),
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
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest("1.6.0"),
        }),
        "host.update.install": () => {
          phase = "preparing";
          return { outcome: "accepted" as const, attemptId: "a1" };
        },
      },
    });
    record("host-a", [
      ...METHODS_WITH_BOUND,
      "host.service.status",
      "host.service.register",
      "host.service.deregister",
    ]);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await screen.findByRole("button", { name: "Update now" }));
    await waitFor(() => {
      expect(
        useHostServiceWriteLatchStore.getState().byHost["host-a"]
          ?.updateDispatch ?? null,
      ).not.toBeNull();
    });

    // Let the preparing frame land (latch released, `seen` flipped), then let
    // the attempt fall quiet so the page is not gated by a live update.
    await vi.advanceTimersByTimeAsync(11_000);
    await waitFor(() => {
      expect(
        useHostServiceWriteLatchStore.getState().byHost["host-a"]
          ?.updateDispatch?.seen,
      ).toBe(true);
    });
    phase = "quiet";
    await vi.advanceTimersByTimeAsync(11_000);

    await selectHostOverviewTab("installation");
    fireEvent.click(
      await screen.findByTestId("host-overview-service-deregister"),
    );
    await screen.findByTestId("confirm-destructive-dialog");
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(
        useHostServiceWriteLatchStore.getState().byHost["host-a"]
          ?.updateDispatch ?? null,
      ).toBeNull();
    });

    // The service comes back under the same id and its attempt parks. With no
    // slot there is nothing to own it, so nothing opens.
    phase = "parked";
    await vi.advanceTimersByTimeAsync(11_000);
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
  });
});

describe("HostOverviewPanel — the dialog's Force bypasses the catalog gate (i), and a stage-less waiting-for-work Force (j)", () => {
  it("(i) the dialog's Force dispatches host.update.activate carrying the OBSERVED attempt position, even though the catalog lacks the attempt's target version", async () => {
    const activateCalls: unknown[] = [];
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
            // Use distinct nondefault values to catch hardcoded or swapped
            // positions in the request.
            generation: 4,
            sequence: 7,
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
        // Omit the target from the catalog. Legacy installForce would refuse
        // it, while bound activation uses the observed attempt.
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest("9.9.9"),
        }),
        "host.update.activate": (req) => {
          activateCalls.push(req);
          return { outcome: "accepted" as const, attemptId: "a1" };
        },
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // Manual Restart can open a bound offer without owning the dispatch.
    fireEvent.click(
      await screen.findByTestId("host-overview-operation-restart"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");
    expect(screen.queryByText(/Traycer couldn't verify/)).toBeNull();

    fireEvent.click(screen.getByTestId("host-busy-force"));
    await waitFor(() => {
      expect(activateCalls).toEqual([
        {
          attemptId: "a1",
          force: true,
          expected: { generation: 4, sequence: 7 },
        },
      ]);
    });
  });

  it("(j) a waiting-for-work attempt with NO staged record and a positive busySessionCount shows Force update… and dispatches host.update.continue", async () => {
    const continueCalls: unknown[] = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      // Unmanaged: no staged record at all — the case `installForce` cannot
      // express, which is the whole reason `continueAttempt` exists.
      installation: { status: "unmanaged" as const },
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.5.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: true,
          // ⚠ THE PIN: a POSITIVE reported count. Falsifies: forgetting that
          // `offersForceRestart` still gates the control on a positive
          // host-reported count — this rule was
          // NOT changed by this cutover. A `null` or zero count here would
          // hide "Force update…" even though `attemptControl` names the
          // continuation.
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
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest("1.6.0"),
        }),
        "host.update.continue": (req) => {
          continueCalls.push(req);
          return { outcome: "accepted" as const, attemptId: "a1" };
        },
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-force-update"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");
    fireEvent.click(screen.getByTestId("host-busy-force"));
    await waitFor(() => {
      expect(continueCalls).toEqual([
        {
          attemptId: "a1",
          force: true,
          expected: { generation: 1, sequence: 1 },
        },
      ]);
    });
  });
});

describe("HostOverviewPanel — a host without the two methods keeps the legacy routes (k)", () => {
  it("activation debt still opens the cooperative restart confirmation, never the bound dialog", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0",
      installation: managedInstallation(installRecord("1.2.1"), null),
    });
    record("host-a", METHODS_WITHOUT_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // This host lacks bound methods and reports no attempt ID. Restart uses
    // the legacy route. The notices strip owns in-flight debt copy.
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-card").textContent,
      ).toContain("Update installed — restart host to finish");
    });
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();

    fireEvent.click(screen.getByTestId("host-overview-operation-restart"));
    await screen.findByTestId("confirm-destructive-dialog");
  });

  it("an ATTEMPT-reporting host whose manifest lacks the methods offers NO activation route at all — no control, no dialog, no dispatch", async () => {
    // Attempt authority suppresses the legacy route despite the install
    // record. An attempt ID alone cannot enable bound activation without
    // a negotiated method. Legacy facts never reach that check.
    const activateCalls: unknown[] = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0",
      installation: managedInstallation(installRecord("1.2.1"), null),
      overrideHandlers: {
        "host.status": () => ({
          ready: true,
          hostVersion: "1.2.0",
          protocolVersion: { major: 1, minor: 3 },
          busy: false,
          busySessionCount: 2,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation: attempt({
            phase: "waiting-to-activate",
            execution: "parked",
            targetVersion: "1.2.1",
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
        // Registered so "never called" is a fact about the page's routing and
        // not about a handler that was missing anyway.
        "host.update.activate": (request) => {
          activateCalls.push(request);
          return { outcome: "accepted" as const, attemptId: "a1" };
        },
      },
    });
    record("host-a", METHODS_WITHOUT_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await screen.findByTestId("host-overview-operation-phase");
    expect(screen.queryByTestId("host-overview-operation-restart")).toBeNull();
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    expect(activateCalls).toEqual([]);
  });

  it("a staged wait still dispatches host.update.install {force: true} through the legacy Force route", async () => {
    // Capture the whole legacy payload to catch an added intent field.
    const installCalls: unknown[] = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      busy: true,
      busySessionCount: 1,
      hostVersion: "1.2.0",
      installation: managedInstallation(
        installRecord("1.2.0"),
        stagedRecord("1.3.0"),
      ),
      overrideHandlers: {
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest("1.3.0"),
        }),
        "host.update.install": (request) => {
          installCalls.push(request);
          return { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    record("host-a", METHODS_WITHOUT_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-force-update"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");
    fireEvent.click(screen.getByTestId("host-busy-force"));
    await waitFor(() => {
      expect(installCalls).toEqual([
        {
          version: "1.3.0",
          force: true,
          acceptStoreFormatLoss: false,
        },
      ]);
    });
  });
});

describe("HostOverviewPanel — the bound methods' cli-failed and dispatch-indeterminate copy (l/m)", () => {
  it("(l) cli-failed {reason: cli-too-old} toasts the CLI-too-old copy and releases the accepted latch", async () => {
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
            phase: "waiting-to-activate",
            execution: "parked",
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
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: updateCheckManifest("1.6.0"),
        }),
        "host.update.activate": () => ({
          outcome: "cli-failed" as const,
          reason: "cli-too-old" as const,
        }),
      },
    });
    record("host-a", METHODS_WITH_BOUND);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-restart"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");
    fireEvent.click(screen.getByTestId("host-busy-force"));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "This computer's Traycer CLI is too old to resume the update. Update the CLI, then try again.",
      );
    });
    // The page-wide gate is not held by a refusal: `settleUpdateDispatch`'s
    // `refused` arm releases `updateInstallAcceptedAt` unconditionally, so
    // the version rows / Update now are not disabled by it.
    await waitFor(() => {
      expect(
        useHostServiceWriteLatchStore.getState().byHost["host-a"]
          ?.updateInstallAcceptedAt ?? null,
      ).toBeNull();
    });
    expect(
      screen
        .queryByRole("button", { name: "Update now" })
        ?.hasAttribute("disabled"),
    ).not.toBe(true);
  });

  it("(m2) the BOUND dispatch's own indeterminate and already-updating arms toast info, not the cli-failed error, and release the latch", async () => {
    // Bound activation uses handleBoundDispatchOutcome. Install tests
    // exercise a separate classifier and cannot catch a cli-failed fallback.
    const scenarios: ReadonlyArray<{
      readonly response: BoundDispatchResponse;
      readonly expected: string;
      /**
       * Whether this outcome RELEASES the page-wide accepted latch, which is a
       * real difference between the two and not incidental: an indeterminate
       * dispatch means nothing is known to be running, so holding lifecycle
       * controls shut would be locking the page on a guess; `already-updating`
       * means an update genuinely IS running, and the latch stays armed until
       * a coarse `updating` frame supersedes it exactly as an accept's would.
       */
      readonly releasesLatch: boolean;
    }> = [
      {
        response: {
          outcome: "dispatch-indeterminate" as const,
          reason: "recovered-complete",
        },
        expected: "The last update already finished.",
        releasesLatch: true,
      },
      {
        // Bound outcomes must strip the suffix independently of install.
        response: {
          outcome: "dispatch-indeterminate" as const,
          reason: `nothing-to-do${STALE_ATTEMPT_CLOSED_SUFFIX}`,
        },
        expected:
          "host-a is already up to date. An interrupted update record was also cleaned up.",
        releasesLatch: true,
      },
      {
        response: { outcome: "already-updating" as const, attemptId: "a1" },
        expected: "host-a is already installing an update.",
        releasesLatch: false,
      },
    ];

    for (const scenario of scenarios) {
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
              phase: "waiting-to-activate",
              execution: "parked",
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
          "host.update.check": () => ({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: updateCheckManifest("1.6.0"),
          }),
          "host.update.activate": () => scenario.response,
        },
      });
      record("host-a", METHODS_WITH_BOUND);
      hostBindingMock.current = bindingWith(fixture.client);
      scopeOverrides.current = scopeFrom("host-a", fixture);
      renderPanel();

      fireEvent.click(
        await screen.findByTestId("host-overview-operation-restart"),
      );
      await screen.findByTestId("host-busy-force-defer-dialog");
      fireEvent.click(screen.getByTestId("host-busy-force"));

      await waitFor(() => {
        expect(toast.info).toHaveBeenCalledWith(scenario.expected);
      });
      // The arm below these two in `handleBoundDispatchOutcome` is
      // `cli-failed`, and falling into it is the precise regression — so the
      // absence of an error toast is half of what this pin asserts.
      expect(vi.mocked(toast.error).mock.calls).toEqual([]);
      const latchAfter = (): number | null =>
        useHostServiceWriteLatchStore.getState().byHost["host-a"]
          ?.updateInstallAcceptedAt ?? null;
      if (scenario.releasesLatch) {
        await waitFor(() => {
          expect(latchAfter()).toBeNull();
        });
      } else {
        expect(latchAfter()).not.toBeNull();
      }

      cleanup();
      resetHostServiceWriteLatchesForTest();
      resetNegotiatedManifests();
      scopeOverrides.current = {};
      hostBindingMock.current = null;
      vi.clearAllMocks();
    }
  });

  /**
   * Test the grammar independently of current producers. The base reason
   * determines the copy, and closure can add at most one clause.
   */
  it("(m) copy is decided on the base reason — each base reads the same plain or suffixed — and a suffixed decline adds the closure clause except where the lead sentence is already about a concluded record", async () => {
    const HOST_CHANGED =
      "The host changed while the update was being prepared. Try again.";
    const CLOSURE_CLAUSE = "An interrupted update record was also cleaned up.";
    const bases: ReadonlyArray<{
      readonly base: string;
      readonly lead: string;
      /**
       * Whether the suffixed form appends the closure clause. False on the two
       * recovery arms and only there: their lead sentence is already about a
       * record being concluded, so the clause would narrate one event twice.
       */
      readonly clauseOnSuffix: boolean;
    }> = [
      {
        base: "nothing-to-do",
        lead: "host-a is already up to date.",
        clauseOnSuffix: true,
      },
      {
        base: "recovered-complete",
        lead: "The last update already finished.",
        clauseOnSuffix: false,
      },
      {
        base: "recovered-failed",
        lead: "The last update failed.",
        clauseOnSuffix: false,
      },
      {
        base: "refused-attempt-gone",
        lead: HOST_CHANGED,
        clauseOnSuffix: true,
      },
      {
        // Its OWN sentence, not HOST_CHANGED. Two producers mean different
        // things by this reason — the host, an undecodable record; the CLI,
        // three consent failures — and "the host changed" is false of all
        // three of the latter.
        base: "refused-unverifiable",
        lead: "host-a could not verify this request against the update record, so nothing was started.",
        clauseOnSuffix: true,
      },
      {
        base: "refused-install-changed",
        lead: HOST_CHANGED,
        clauseOnSuffix: true,
      },
      {
        // The same attempt moved. Re-read the confirmation before retrying.
        base: "refused-attempt-moved",
        lead: "The update moved on while you were deciding, so host-a did not act on it. Re-read the confirmation and confirm again.",
        clauseOnSuffix: true,
      },
    ];

    const scenarios: ReadonlyArray<{
      readonly reason: string;
      readonly expected: string;
      /** Whether this sentence is allowed to show the wire suffix. */
      readonly showsSuffix: boolean;
    }> = [
      ...bases.flatMap((row) => [
        { reason: row.base, expected: row.lead, showsSuffix: false },
        {
          reason: `${row.base}${STALE_ATTEMPT_CLOSED_SUFFIX}`,
          expected: row.clauseOnSuffix
            ? `${row.lead} ${CLOSURE_CLAUSE}`
            : row.lead,
          showsSuffix: false,
        },
      ]),
      // The DIAGNOSTIC arm, both forms. An unenumerated reason keeps the
      // generic sentence with the reason named — and names it UNSTRIPPED,
      // which is the one place the suffix is meant to reach the eye: this
      // sentence exists to be pasted into a support thread, so it reports the
      // raw vocabulary the host used. It adds no clause either, for the same
      // reason the recovery arms do not: the string already says it.
      {
        reason: "refused-something-else",
        expected:
          "Couldn't confirm the update started on host-a: refused-something-else. Watching for progress.",
        showsSuffix: false,
      },
      {
        reason: `refused-something-else${STALE_ATTEMPT_CLOSED_SUFFIX}`,
        expected: `Couldn't confirm the update started on host-a: refused-something-else${STALE_ATTEMPT_CLOSED_SUFFIX}. Watching for progress.`,
        showsSuffix: true,
      },
    ];

    for (const scenario of scenarios) {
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
            reason: scenario.reason,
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

      // Asserted BEFORE the sentence, because it is the fact that separates a
      // decided sentence from the generic one, and it is the whole signature
      // of the regression this pin watches: comparing the raw reason drops
      // every suffixed decline into the diagnostic arm, where the suffix
      // reaches the eye. A row that only compared the full string would go red
      // there too, but would not say WHY.
      expect(
        typeof message === "string" &&
          message.includes(STALE_ATTEMPT_CLOSED_SUFFIX),
      ).toBe(scenario.showsSuffix);
      expect(message).toBe(scenario.expected);

      cleanup();
      resetHostServiceWriteLatchesForTest();
      resetNegotiatedManifests();
      scopeOverrides.current = {};
      hostBindingMock.current = null;
      vi.clearAllMocks();
    }
  });

  it("(m3) the imported suffix constant IS the wire string, so a protocol rename reddens here rather than in production", () => {
    // The matrix uses the imported suffix. Check the wire spelling separately.
    expect(STALE_ATTEMPT_CLOSED_SUFFIX).toBe("-stale-attempt-closed");
  });
});
