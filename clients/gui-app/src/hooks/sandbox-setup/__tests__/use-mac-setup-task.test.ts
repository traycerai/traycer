import type { MacSetupTask } from "@/components/sandbox-setup/sandbox-setup-script-box";
import { createElement, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createAppQueryClient } from "@/lib/query-client";
import type {
  SandboxBooking,
  SandboxTermOffer,
} from "@traycer/protocol/host/sandbox-booking";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import {
  act,
  cleanup,
  renderHook as render,
  waitFor,
} from "@testing-library/react";
import {
  BOOKED_MAC_ROW,
  EMPTY_BOOKING,
  REUSE_OFFER,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-booking";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import { buildHostScopeOptions } from "@/components/settings/host-scope/host-scope-model";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  useSandboxesPageStore,
  dismissMacSetupSheet,
} from "@/stores/sandboxes/sandboxes-page-store";
import { useMacSetupTask } from "../use-mac-setup-task";

const fixture = vi.hoisted(() => ({
  late: false,
  organization: false,
  navigate: vi.fn(() => Promise.resolve()),
  list: { sandboxes: [] } as SandboxListResponse,
  updatedAt: 1,
  bookings: [] as SandboxBooking[],
  offers: [] as SandboxTermOffer[],
  unavailable: false,
}));
function options() {
  const registry = fixture.late ? [] : [host];
  return buildHostScopeOptions({
    directory: registry.map((item) =>
      hostListItemToDirectoryEntry(item, "wss://relay.example.test"),
    ),
    registry,
    localHostId: null,
    activeHostId: null,
    localService: undefined,
    localPlatform: null,
    hasLiveSession: () => false,
    leases: [],
    authorityAttached: false,
    localHostSettingUp: false,
    localHostTerminalRunNote: null,
    sandboxes: fixture.list.sandboxes,
    sandboxListFailed: false,
    nowMs: stopped.createdAt,
  });
}
vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => ({ hosts: options(), readHosts: options }),
}));
const { booking, ...ordinary } = BOOKED_MAC_ROW;
const stopped = { ...ordinary, state: "stopped" } as const;
const { hostId, environmentId } = stopped;
const payer = booking.payer;
const host: HostListItem = {
  hostId,
  displayName: stopped.displayName,
  kind: "sandbox",
  platform: "darwin",
  owner: payer,
  publicKey: "fixture",
  createdAt: "2026-01-01T00:00:00Z",
  updatePolicy: "manual",
  status: {
    connectivity: "connectable",
    viewerReachability: "unknown",
    clientCloud: "ok",
    updateState: "current",
    appVersion: "1.5.0",
    lastSeenAt: "2026-01-01T00:00:00Z",
  },
  sandboxState: "stopped",
  sandboxFrozen: false,
  profile: "agent",
};
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => fixture.navigate,
}));
const auth = {
  chosenSignIn: () => payer.id,
  signInCurrent: () => true,
  getSandboxBookings: vi.fn((_environmentId: string) =>
    Promise.resolve({ kind: "ok", bookings: fixture.bookings }),
  ),
  getSandboxBookingOffers: vi.fn((_environmentId: string) =>
    Promise.resolve(
      fixture.unavailable
        ? { kind: "network-error", detail: "offline" }
        : { kind: "ok", offers: fixture.offers },
    ),
  ),
};
function renderHook(callback: () => MacSetupTask | null) {
  const client = createAppQueryClient();
  return render(callback, {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children),
  });
}
async function press(open: (() => void) | undefined) {
  await act(() => Promise.resolve(open?.()));
}
const sheet = () => useSandboxesPageStore.getState().macSetupSheet;
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    isSuccess: true,
    data: {
      environments: [
        {
          environmentId,
          ownerKind: fixture.organization ? "organization" : payer.kind,
          ownerId: payer.id,
        },
      ],
    },
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-list-query")
  >()),
  useSandboxList: () => ({
    isSuccess: true,
    data: fixture.list,
    dataUpdatedAt: fixture.updatedAt,
    refetch: () => Promise.resolve({ isSuccess: true, data: fixture.list }),
  }),
}));
vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-reads", () => ({
  useSandboxSetupIdentity: () => ({ userId: payer.id, auth }),
}));
vi.mock("@/lib/relative-time", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/relative-time")>()),
  useSampledNowWhen: () => stopped.createdAt,
}));

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(stopped.createdAt);
  fixture.organization = false;
  fixture.late = false;
  fixture.list = { sandboxes: [stopped] };
  fixture.bookings = [booking, EMPTY_BOOKING];
  fixture.offers = [REUSE_OFFER];
  fixture.unavailable = false;
  fixture.updatedAt = 1;
  auth.getSandboxBookingOffers.mockClear();
  auth.getSandboxBookings.mockClear();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: payer.id, username: "example" },
  });
  __resetTabNavigationControllerForTesting();
});
afterEach(() => {
  cleanup();
  for (const draft of useLandingDraftStore.getState().drafts)
    useStagedSandboxStore.getState().clear(landingDraftOwnSurfaceKey(draft.id));
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  vi.restoreAllMocks();
  fixture.navigate.mockClear();
  __resetTabNavigationControllerForTesting();
});

describe("the Setup button's Mac destination", () => {
  it("uses the scoped reads with ordinary sandbox and catalogue answers", async () => {
    fixture.list = { sandboxes: [] };
    const { result } = renderHook(() =>
      useMacSetupTask(environmentId, true, vi.fn()),
    );
    await waitFor(() => expect(result.current?.target.kind).toBe("reuse"));
    expect(auth.getSandboxBookings).toHaveBeenCalledWith(environmentId);
    expect(auth.getSandboxBookingOffers).toHaveBeenCalledWith(environmentId);
  });
  it("skips the stopped Mac until the directory arrives", async () => {
    fixture.late = true;
    const { result } = renderHook(() =>
      useMacSetupTask(environmentId, true, vi.fn()),
    );
    await waitFor(() => expect(result.current?.target.kind).toBe("reuse"));
    await press(result.current?.open);
    expect(sheet()?.choice.kind).toBe("reuse");
    expect(useLandingDraftStore.getState().drafts).toHaveLength(0);
  });
  it("recomputes when the directory catches up and checks again at the press", async () => {
    fixture.late = true;
    const { result, rerender } = renderHook(() =>
      useMacSetupTask(environmentId, true, vi.fn()),
    );
    await waitFor(() => expect(result.current?.target.kind).toBe("reuse"));
    fixture.late = false;
    rerender();
    expect(result.current?.target.kind).toBe("sandbox");
    fixture.late = true;
    await press(result.current?.open);
    expect(sheet()).toBeNull();
    expect(useLandingDraftStore.getState().drafts).toHaveLength(0);
  });
  it("refreshes offers while open and picks the newly freed earlier Mac on press", async () => {
    fixture.list = { sandboxes: [] };
    fixture.bookings = [];
    fixture.offers = [];
    const { result, rerender } = renderHook(() =>
      useMacSetupTask(environmentId, true, vi.fn()),
    );
    await waitFor(() => expect(result.current?.target.kind).toBe("book"));
    fixture.bookings = [EMPTY_BOOKING];
    fixture.offers = [REUSE_OFFER];
    fixture.updatedAt++;
    rerender();
    await waitFor(() => expect(result.current?.target.kind).toBe("reuse"));
    const first = {
      ...booking,
      sandboxId: null,
      generation: booking.generation + 1,
    };
    const offer = {
      ...REUSE_OFFER,
      bookingId: first.bookingId,
      generation: first.generation,
    };
    fixture.bookings = [EMPTY_BOOKING, first];
    fixture.offers = [REUSE_OFFER, offer];
    await press(result.current?.open);
    expect(sheet()?.choice).toEqual({ kind: "reuse", offer });
    expect(auth.getSandboxBookingOffers).toHaveBeenCalledTimes(3);
  });
  it.each(["first", "last"])(
    "hands the sheet the confirmed free Mac when the booking without an offer is %s",
    async (order) => {
      fixture.list = { sandboxes: [] };
      const later = {
        ...EMPTY_BOOKING,
        bookingId: "later",
        paidUntil: EMPTY_BOOKING.paidUntil + 60_000,
        workCutoffAt: EMPTY_BOOKING.workCutoffAt + 60_000,
      };
      fixture.bookings =
        order === "first" ? [later, EMPTY_BOOKING] : [EMPTY_BOOKING, later];
      fixture.offers = [REUSE_OFFER];
      const { result } = renderHook(() =>
        useMacSetupTask(environmentId, true, vi.fn()),
      );
      const choice = { kind: "reuse", offer: REUSE_OFFER };
      await waitFor(() => expect(result.current?.target).toEqual(choice));
      await press(result.current?.open);
      expect(auth.getSandboxBookingOffers).toHaveBeenCalledTimes(2);
      expect(sheet()?.choice).toEqual(choice);
      expect(REUSE_OFFER.amountMc).toBe(0);
    },
  );
  it("does not stage a Mac whose booking changed generation during the gesture", async () => {
    const { result } = renderHook(() =>
      useMacSetupTask(environmentId, true, vi.fn()),
    );
    await waitFor(() => expect(result.current?.target.kind).toBe("sandbox"));
    fixture.bookings = [
      { ...booking, generation: booking.generation + 1 },
      EMPTY_BOOKING,
    ];
    await press(result.current?.open);
    expect(useLandingDraftStore.getState().drafts).toHaveLength(0);
    expect(sheet()).toBeNull();
  });
  it("withholds a destination if offers cannot be read", async () => {
    fixture.list = { sandboxes: [] };
    fixture.unavailable = true;
    const { result } = renderHook(() =>
      useMacSetupTask(environmentId, true, vi.fn()),
    );
    await waitFor(() =>
      expect(auth.getSandboxBookingOffers).toHaveBeenCalled(),
    );
    expect(result.current).toBeNull();
  });
  it("names the stopped Mac and opens its unsent task ahead of a free offer", async () => {
    const close = vi.fn();
    const { result } = renderHook(() =>
      useMacSetupTask(environmentId, true, close),
    );
    await waitFor(() => expect(result.current?.target.kind).toBe("sandbox"));
    expect(result.current?.target).toMatchObject({
      kind: "sandbox",
      name: stopped.displayName,
    });
    await press(result.current?.open);
    const [draft] = useLandingDraftStore.getState().drafts;
    expect(
      readStagedSandbox(landingDraftOwnSurfaceKey(draft.id)),
    ).toMatchObject({
      phase: "staged",
      target: {
        kind: "existing",
        hostId,
        verb: "start",
        sandboxId: stopped.id,
      },
    });
    expect(fixture.navigate).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(sheet()).toBeNull();
  });
  it("does not replace the free Mac shown on screen with a purchase or carry a gesture across sign-out", async () => {
    fixture.list = { sandboxes: [] };
    const close = vi.fn();
    const { result, rerender } = renderHook(() =>
      useMacSetupTask(environmentId, true, close),
    );
    await waitFor(() => expect(result.current?.target.kind).toBe("reuse"));
    const free = result.current;
    expect(free?.target.kind).toBe("reuse");
    fixture.bookings = [];
    fixture.offers = [];
    await press(free?.open);
    rerender();
    await waitFor(() => expect(result.current?.target.kind).toBe("book"));
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    await press(result.current?.open);
    expect(sheet()).toBeNull();
    expect(fixture.navigate).not.toHaveBeenCalled();
  });
  it("hands the sheet a team payer without using a personal offer with the same id", async () => {
    fixture.organization = true;
    fixture.list = { sandboxes: [] };

    const { result } = renderHook(() =>
      useMacSetupTask(environmentId, true, vi.fn()),
    );
    await waitFor(() => expect(result.current?.target.kind).toBe("book"));
    await press(result.current?.open);
    expect(sheet()).toEqual(
      expect.objectContaining({
        payer: { kind: "team", id: payer.id },
        choice: { kind: "book" },
      }),
    );
  });
  it("dismisses only the matching sheet and keeps the editor open until confirmation", async () => {
    fixture.list = { sandboxes: [] };
    const close = vi.fn();
    const { result, unmount } = renderHook(() =>
      useMacSetupTask(environmentId, true, close),
    );
    await waitFor(() => expect(result.current?.target.kind).toBe("reuse"));
    await press(result.current?.open);
    const free = sheet();
    if (!free) throw new Error("Expected the sheet request");
    expect(free).toMatchObject({
      environmentId,
      payer,
      os: "macos",
      message: "Set up this environment.",
      choice: { kind: "reuse", offer: REUSE_OFFER },
    });
    dismissMacSetupSheet(free);
    expect(sheet()).toBeNull();
    await press(result.current?.open);
    dismissMacSetupSheet(free);
    expect(sheet()).not.toBeNull();
    expect(close).not.toHaveBeenCalled();
    expect(fixture.navigate).not.toHaveBeenCalled();
    unmount();
    expect(sheet()).toBeNull();
  });
});
