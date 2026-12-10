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
          // ⚠ THE PIN: the preparing frames MUST also carry the coarse
          // `updateProgress: {state:"updating"}` marker. Falsifies: dropping
          // this from the fixture would leave `updateInstallAcceptedAt`
          // armed (no `view.updateProgress.state === "updating"` frame ever
          // releases it — see `host-overview-panel.tsx`'s effect beside that
          // latch), so "preparing frames released the latch" reddens exactly
          // as named.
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

    // (a), second half: parked — the dialog opens WITH NO CLICK.
    phase = "parked";
    await vi.advanceTimersByTimeAsync(11_000);
    await screen.findByTestId("host-busy-force-defer-dialog");

    // (b): Defer, then the next poll with the SAME `waiting-to-activate a1`
    // frame — stays closed. Falsifies: dropping the `autoOpenedFor` write
    // — without it this poll would
    // re-satisfy `deriveActivationAutoOpen` and reopen the dialog.
    fireEvent.click(screen.getByTestId("host-busy-defer"));
    await waitFor(() => {
      expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    });
    await vi.advanceTimersByTimeAsync(11_000);
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();

    // (c): the card's own Restart reopens it — `attemptControl.intent ===
    // "activate"` routes `onRestart` to `openBoundOffer`, which never reads
    // `autoOpenedFor` (that guard is the AUTO-open's alone); it only records
    // the shot as spent, see the held-gate suite below.
    fireEvent.click(screen.getByTestId("host-overview-operation-restart"));
    await screen.findByTestId("host-busy-force-defer-dialog");

    // Force from THIS reopened dialog dispatches the bound activate.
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
    // Falsifies: clearing the slot on ANY different attempt id regardless of
    // `seen` — that would drop the a1 slot the
    // moment the a0 frame arrived and this test's final `findByTestId` would
    // time out.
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
        // The ACK names a1 while `host.status` keeps answering a0 for the
        // next polls — the ordinary race between the accept and the poll.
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

    // a1 is finally observed, parked — the slot's `seen` flips and the
    // auto-open condition is satisfied for the FIRST time.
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

    // Falsifies: `deriveActivationAutoOpen` reached without a `dispatch !==
    // null` guard — this page never dispatched anything (`updateDispatch`
    // stays null for host-a), so a park that was already there on load must
    // never open a modal nobody asked for.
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
    // The auto-open decision is `deriveActivationAutoOpen`, a private
    // function of `host-overview-panel.tsx` with no export — so the slot's
    // OWN half of "otherwise qualifying" (seen, this mount's incarnation) is
    // set up directly against the exported dispatch store rather than
    // through a real dispatch, and `newOverviewIncarnation` is pinned so the
    // manufactured slot names the SAME incarnation the mounted panel
    // registers.
    //
    // ⚠ HONEST LIMIT, stated so nobody later reads more into this pin than it
    // carries: `deriveActivationAutoOpen`'s `!input.usable` clause is NOT
    // independently falsifiable through the mounted panel, and deleting that
    // clause alone leaves this test green. `usable` is
    // `isHostScopeUsable(scope.status) && client !== null`, and the same
    // predicate gates the `host.status` query, so an unusable scope has no
    // live view to offer either — while the record leg, which IS still read
    // for a local host, can only ever project `restarting` or `unknown` and
    // never the `waiting-to-activate` the auto-open requires. The clause is
    // defence in depth over a state the wiring already forecloses. What this
    // pin does hold is the OUTCOME the invariant names — no bound
    // dispatch surfaces on an unusable scope — against the compound
    // condition, which is what would actually regress if either half moved.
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
    // A real `gcTime`, unlike every other pin's `newQueryClient()`: this test
    // needs the `host.status` / `host.getInstallationInfo` queries to SURVIVE
    // the unmount below long enough for the settle's invalidation to have
    // something to mark. `gcTime: 0` (this suite's usual default, for fast
    // cleanup between tests) would garbage-collect them the instant the last
    // observer unsubscribes, which is exactly what this pin's own unmount
    // does — and the assertion would pass or fail for the wrong reason.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const firstMount = render(panelElement(queryClient));
    await selectHostOverviewTab("updates");

    fireEvent.click(await screen.findByRole("button", { name: "Update now" }));
    // Dispatched, still pending — `host.update.install` has not answered.
    firstMount.unmount();

    // Falsifies: gating the latch settlement / read invalidation on the
    // incarnation — that would leave both
    // stranded when the settle for a retired mount runs, which is exactly
    // what this resolves next.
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

    // The ownership WRITE, in contrast, must NOT have happened for the
    // retired mount: unmounting ran the panel's incarnation DISPOSER, which
    // retires the token from `liveOverviewIncarnations`, so
    // `settleUpdateDispatch`'s `isLiveOverviewIncarnation` check refuses it.
    // (Nothing here concerns `host.service.deregister`, which is a different
    // mechanism that clears the slot for its own reason — see the pin for it.)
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

    // The page's Restart still works: the incarnation gate is scoped to the
    // dispatch SLOT alone. The
    // attempt itself finishing is what releases the LIFECYCLE gate (a
    // `preparing` attempt legitimately disables the header while it runs,
    // same as the lifecycle-gate matrix) — clear it here to prove the page as a whole
    // is not bricked by the earlier unmount, not to re-test the gate itself.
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
    // THE PIN. The slot's fourth clear. `host.service.deregister` removes the
    // service the dispatch was made about; `hostId` is a stable string, so
    // installing the service again reuses it — and without this clear the
    // freshly registered service's first `waiting-to-activate a1` frame is
    // read as this page's own dispatch parking, and opens a dialog about an
    // attempt belonging to a service that no longer exists.
    //
    // Falsifies: dropping the `clearUpdateDispatch` from
    // `useHostServiceDeregister`'s accepted arm (`host-overview-rpc.ts`).
    // Without it the slot survives, `seen` flips on the frame below, and the
    // dialog opens.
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
            // Deliberately NOT the fixture default of 1/1. `expected` must be
            // the position this page OBSERVED, and an assertion against 1/1
            // would pass equally against a hardcoded default or a value
            // synthesised at the dispatch site — the two failures this field
            // exists to prevent. Distinct numbers are what make the assertion
            // below evidence of provenance rather than of shape.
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
        // The catalog does NOT list "1.6.0" — the attempt's own target.
        // Falsifies: routing the dialog's Force through `installForce`
        // — `installForce` would call
        // `describeForceUpdateRefusal`, find no entry for "1.6.0", and show
        // #1756's refusal notice instead of dispatching.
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

    // This park was never dispatched by this page (`updateDispatch` is
    // null), so no dialog opens by itself — reached instead via the card's
    // own Restart, which routes through `attemptControl` regardless of
    // ownership (see the (a)/(c) pin for the auto-open path).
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

    // No auto-open and no bound dispatch reachable: `updates.activate` /
    // `updates.continueAttempt` are both `null` for this host, and this
    // legacy-facts park carries no `attemptId` at all, so
    // `deriveAttemptControl` returns `null` regardless. The notices strip
    // carries the debt sentence while it is in-flight - the answer card
    // withholds its own answer for any in-flight kind (see
    // host-overview-notices.test.tsx's duplication regression).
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
    // The cohort the method gate actually exists for, and the one the two
    // pins around it cannot reach: a host new enough to report a schema-v2
    // attempt (so `deriveAttemptControl` HAS an `attemptId` to work with) but
    // whose handshake never negotiated `host.update.activate`. The
    // legacy-facts cases beside this one return `null` from
    // `deriveAttemptControl` before the gate is consulted at all, so they stay
    // green whether or not it exists.
    //
    // What this host correctly offers is NOTHING. The frame declares
    // `authority: "attempt"`, which suppresses the legacy activation-debt
    // route the previous pin uses (the install record below is present and
    // deliberately ignored), and the bound route is gated off — so the card
    // renders no Restart control rather than one that leads somewhere the
    // transport would refuse.
    //
    // Falsifies: carrying the intent as a REQUEST FIELD instead of as its own
    // method. With nothing to negotiate, every
    // host reads as capable, `deriveAttemptControl` names the activation, and
    // `onRestart` becomes `openBoundOffer` — the control reappears and this
    // pin's first assertion reddens.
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
    // The WHOLE request, not a projection of it. `toEqual` against the exact
    // three-field shape is what makes this pin falsify "carry the intent as a
    // request field instead of a method": an added `intent` (or any other
    // field smuggled onto the legacy install) reddens here, where recording
    // only `version` and `force` would have swallowed it.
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
    // Pin (m) below drives every reason through `host.update.install`, which
    // reaches `classifyInstallOutcome` — a different function from the one the
    // bound methods use. So deleting `handleBoundDispatchOutcome`'s
    // `dispatch-indeterminate` / `already-updating` arms left nothing red:
    // both outcomes would fall through to the `cli-failed` tail below them and
    // toast an ERROR with `response.reason` read off an arm that has none.
    //
    // Falsifies: exactly that deletion. Both arms are routed through
    // `host.update.activate` here, and the assertions separate `toast.info`
    // from `toast.error` rather than just checking a string.
    const scenarios: ReadonlyArray<{
      readonly label: string;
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
        label: "dispatch-indeterminate",
        response: {
          outcome: "dispatch-indeterminate" as const,
          reason: "recovered-complete",
        },
        expected: "The last update already finished.",
        releasesLatch: true,
      },
      {
        // Q26, on the BOUND arm. Pin (m) drives the install call site; this
        // row is the only one that shows the bound one strips too, which is
        // the difference between one shared decider and a second copy of the
        // arms that would pass (m) while reading
        // "Couldn't confirm the update started on host-a:
        // nothing-to-do-stale-attempt-closed" here.
        label: "dispatch-indeterminate, suffixed",
        response: {
          outcome: "dispatch-indeterminate" as const,
          reason: `nothing-to-do${STALE_ATTEMPT_CLOSED_SUFFIX}`,
        },
        expected:
          "host-a is already up to date. An interrupted update record was also cleaned up.",
        releasesLatch: true,
      },
      {
        label: "already-updating",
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
   * Q26. The copy is decided on the BASE reason, so a decline that also closed
   * a stranded attempt reads as the same answer it would have read without the
   * closure, plus at most one clause.
   *
   * WHAT THE SUFFIXED HALF OF THIS TABLE IS. It tests the DECISION FUNCTION,
   * not a census of what hosts emit.
   *
   * The suffix is appended by ONE gate on the decline path, and which bases can
   * pass that gate is a property of the PRODUCER, not of the grammar. That
   * property moves: `refused-attempt-moved` can pass the gate as this is
   * written and cannot once the bound-identity guard widens, because the
   * widened guard fires exactly when that reason is minted. A comment counting
   * today's passers would be false twice inside one round — and false at the
   * moment this branch merges, since the commit that falsifies it is picked
   * directly beneath this one.
   *
   * So these rows test the decision function against the GRAMMAR, which permits
   * the suffix on any base. They are not a census, and a row is not evidence
   * that a producer emits that form.
   *
   * Same distinction the null-target rows in `host-update-operation-copy` had
   * to be retitled for: a pin can have correct coverage and a false
   * description, and the description is what the next reader reasons from.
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
        // P1 window A's answer at the binding site: the attempt is present and
        // is the one named, but its POSITION moved. Its own sentence, because
        // the only correct response differs — look again, rather than retry.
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
    // Pin (m) builds every suffixed reason FROM the constant, which is what
    // keeps a second spelling of the suffix out of gui-app — and is also why
    // pin (m) alone cannot tell a rename from a rewrite: rename the constant
    // and those rows agree with the new value while a real host keeps sending
    // the old one. This row is the other half. It is the only place in gui-app
    // that spells the suffix out.
    expect(STALE_ATTEMPT_CLOSED_SUFFIX).toBe("-stale-attempt-closed");
  });
});
