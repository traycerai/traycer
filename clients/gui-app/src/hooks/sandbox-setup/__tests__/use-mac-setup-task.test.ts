import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  BOOKED_MAC_ROW,
  EMPTY_BOOKING,
  REUSE_OFFER,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-booking";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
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
  organization: false,
  navigate: vi.fn(() => Promise.resolve()),
  list: { sandboxes: [], bookings: [] } as SandboxListResponse,
}));
const stopped = { ...BOOKED_MAC_ROW, state: "stopped" } as const;
const { hostId, environmentId } = stopped;
const payer = stopped.booking.payer;
const host = hostScopeOptionFixture({
  hostId,
  name: stopped.displayName,
  kind: "sandbox",
  isLocalMachine: false,
  connectable: false,
  sandbox: {
    state: stopped.state,
    registryState: stopped.state,
    frozen: false,
    teamOwned: false,
    ownerKind: "user",
    summary: stopped,
  },
});
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => fixture.navigate,
}));
vi.mock(
  "@/components/settings/host-scope/read-host-options",
  async (original) => ({
    ...(await original<
      typeof import("@/components/settings/host-scope/read-host-options")
    >()),
    readHostOptions: () => [host],
  }),
);
vi.mock("@/providers/use-runner-host", () => ({ useRunnerHost: () => null }));
vi.mock("@/lib/host", async (original) => ({
  ...(await original<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));
vi.mock("@tanstack/react-query", async (original) => ({
  ...(await original<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => null,
}));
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
  useSandboxList: () => ({ isSuccess: true, data: fixture.list }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({
    isSuccess: true,
    data: { termOffers: [REUSE_OFFER] },
  }),
}));
vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-reads", () => ({
  useSandboxSetupIdentity: () => ({ userId: payer.id }),
}));
vi.mock("@/lib/relative-time", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/relative-time")>()),
  useSampledNowWhen: () => stopped.createdAt,
}));

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(stopped.createdAt);
  fixture.organization = false;
  fixture.list = { sandboxes: [stopped], bookings: [EMPTY_BOOKING] };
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
  it("names the stopped Mac and opens its unsent task ahead of a free offer", () => {
    const close = vi.fn();
    const { result } = renderHook(() =>
      useMacSetupTask(environmentId, true, close),
    );
    expect(result.current?.target).toMatchObject({
      kind: "sandbox",
      name: stopped.displayName,
    });
    act(() => result.current?.open());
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
  it("does not replace the free Mac shown on screen with a purchase or carry a gesture across sign-out", () => {
    fixture.list = { sandboxes: [], bookings: [EMPTY_BOOKING] };
    const close = vi.fn();
    const { result, rerender } = renderHook(() =>
      useMacSetupTask(environmentId, true, close),
    );
    const free = result.current;
    expect(free?.target.kind).toBe("reuse");
    fixture.list = { sandboxes: [], bookings: [] };
    rerender();
    expect(result.current?.target.kind).toBe("book");
    act(() => free?.open());
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    act(() => result.current?.open());
    expect(sheet()).toBeNull();
    expect(fixture.navigate).not.toHaveBeenCalled();
  });
  it("hands the sheet a team payer without using a personal offer with the same id", () => {
    fixture.organization = true;
    fixture.list = { sandboxes: [], bookings: [EMPTY_BOOKING] };

    const { result } = renderHook(() =>
      useMacSetupTask(environmentId, true, vi.fn()),
    );
    act(() => result.current?.open());
    expect(sheet()).toEqual(
      expect.objectContaining({
        payer: { kind: "team", id: payer.id },
        choice: { kind: "book" },
      }),
    );
  });
  it("dismisses only the matching sheet and keeps the editor open until confirmation", () => {
    fixture.list = { sandboxes: [], bookings: [EMPTY_BOOKING] };
    const close = vi.fn();
    const { result, unmount } = renderHook(() =>
      useMacSetupTask(environmentId, true, close),
    );
    act(() => result.current?.open());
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
    act(() => result.current?.open());
    dismissMacSetupSheet(free);
    expect(sheet()).not.toBeNull();
    expect(close).not.toHaveBeenCalled();
    expect(fixture.navigate).not.toHaveBeenCalled();
    unmount();
    expect(sheet()).toBeNull();
  });
});
