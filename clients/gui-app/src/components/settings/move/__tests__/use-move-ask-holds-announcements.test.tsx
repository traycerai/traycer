import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import type { ThisComputer } from "@/components/settings/move/this-computer";
import { useMoveAskHoldsAnnouncements } from "@/components/settings/move/use-move-ask-holds-announcements";
import { useHostQuery } from "@/hooks/host/use-host-query";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
import {
  openMoveDialog,
  useOnePlanMoveStore,
} from "@/stores/settings/one-plan-move-store";

const HOST_ID = "local-host";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetNegotiatedManifests();
  useMoveSheetStore.getState().closeSheet();
  useOnePlanMoveStore.setState({
    request: null,
    keptLocalHostIds: new Set(),
    keptLocalByAccount: {},
  });
  useOnboardingStore.setState({ moveInvitationAnswered: false });
  activeComputer = { hostId: null, hostName: "this computer", client: null };
});

function renderOn<Result>(
  computer: ThisComputer,
  useSubject: () => Result,
): {
  readonly current: () => Result;
} {
  activeComputer = computer;
  const queryClient = new QueryClient({
    // The app's own stale time: a return to the window reads a fresh answer too.
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  });
  const { result } = renderHook(useSubject, {
    wrapper: (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    ),
  });
  return { current: () => result.current };
}

function renderHold(
  computer: ThisComputer,
  enabled: boolean,
): {
  readonly current: () => boolean;
} {
  return renderOn(computer, () => useMoveAskHoldsAnnouncements(enabled));
}

function returnToTheWindow(): void {
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
}

/* These hooks use the same local-host boundaries as the neighboring move tests. */
let activeComputer: ThisComputer = {
  hostId: null,
  hostName: "this computer",
  client: null,
};

function invitationOwed(): EnvironmentStatusResponseV14 {
  return environmentStatusFixture({
    principal: { kind: "personal" },
    planes: { records: "local", broker: "local", room: "local" },
  });
}

function computerAnswering(status: EnvironmentStatusResponseV14): ThisComputer {
  return computerServing({ "environment.status": () => status });
}

function computerServing(
  handlers: MockHandlerMap<HostRpcRegistry>,
): ThisComputer {
  const { client } = buildEnvironmentClient({ hostId: HOST_ID, handlers });
  recordNegotiatedHostManifest(HOST_ID, {
    "environment.status": { major: 1, minor: 1 },
  });
  return { hostId: HOST_ID, hostName: "This computer", client };
}

vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => activeComputer.hostId,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => activeComputer.client,
  useHostDirectoryEntryForHostId: () => null,
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({ data: { hosts: [] } }),
}));

describe("useMoveAskHoldsAnnouncements", () => {
  it("holds while the move sheet is open even after the computer moved", async () => {
    const moved = computerAnswering(
      environmentStatusFixture({
        principal: { kind: "personal" },
        planes: { records: "moved", broker: "moved", room: "moved" },
      }),
    );
    const hold = renderHold(moved, true);
    await waitFor(() => expect(hold.current()).toBe(false));

    act(() => {
      useMoveSheetStore.getState().openSheet({
        hostId: HOST_ID,
        hostName: "This computer",
      });
    });
    expect(hold.current()).toBe(true);
  });

  it("holds announcements while the one-plan move dialog has an open request and releases when closed", async () => {
    const moved = computerAnswering(
      environmentStatusFixture({
        principal: { kind: "personal" },
        planes: { records: "moved", broker: "moved", room: "moved" },
      }),
    );
    const hold = renderHold(moved, true);
    await waitFor(() => expect(hold.current()).toBe(false));

    act(() => {
      openMoveDialog({
        hostId: HOST_ID,
        from: "local",
        to: { kind: "personal" },
      });
    });
    expect(hold.current()).toBe(true);

    act(() => {
      useOnePlanMoveStore.getState().close();
    });
    expect(hold.current()).toBe(false);
  });

  it("holds while this computer's move status is pending", () => {
    const { client } = buildEnvironmentClient({
      hostId: HOST_ID,
      handlers: {
        "environment.status": () => new Promise(() => undefined),
      },
    });
    recordNegotiatedHostManifest(HOST_ID, {
      "environment.status": { major: 1, minor: 1 },
    });

    expect(
      renderHold(
        { hostId: HOST_ID, hostName: "This computer", client },
        true,
      ).current(),
    ).toBe(true);
  });

  it("holds for an unanswered move invitation", async () => {
    const hold = renderHold(
      computerAnswering(
        environmentStatusFixture({
          principal: { kind: "personal" },
          planes: { records: "local", broker: "local", room: "local" },
        }),
      ),
      true,
    );

    await waitFor(() => expect(hold.current()).toBe(true));
  });

  it("releases after the move invitation is answered", async () => {
    useOnboardingStore.setState({ moveInvitationAnswered: true });
    const hold = renderHold(
      computerAnswering(
        environmentStatusFixture({
          principal: { kind: "personal" },
          planes: { records: "local", broker: "local", room: "local" },
        }),
      ),
      true,
    );

    await waitFor(() => expect(hold.current()).toBe(false));
  });

  it("releases for moved, team-owned, and unknown computers", async () => {
    const moved = renderHold(
      computerAnswering(
        environmentStatusFixture({
          principal: { kind: "personal" },
          planes: { records: "moved", broker: "moved", room: "moved" },
        }),
      ),
      true,
    );
    await waitFor(() => expect(moved.current()).toBe(false));

    const team = renderHold(
      computerAnswering(
        environmentStatusFixture({
          principal: { kind: "team", teamName: "Designers" },
          planes: { records: "local", broker: "local", room: "local" },
        }),
      ),
      true,
    );
    await waitFor(() => expect(team.current()).toBe(false));

    expect(
      renderHold(
        { hostId: null, hostName: "this computer", client: null },
        true,
      ).current(),
    ).toBe(false);
  });

  it("asks the host once while the invitation stays unanswered", async () => {
    vi.useFakeTimers();
    const read = vi.fn(() => invitationOwed());
    const hold = renderHold(
      computerServing({ "environment.status": read }),
      true,
    );
    await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));

    expect(hold.current()).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("releases on a return to the window after the computer moved elsewhere", async () => {
    const read = vi.fn(() => invitationOwed());
    const hold = renderHold(
      computerServing({ "environment.status": read }),
      true,
    );
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    read.mockReturnValue(
      environmentStatusFixture({
        principal: { kind: "personal" },
        planes: { records: "moved", broker: "moved", room: "moved" },
      }),
    );

    returnToTheWindow();

    await waitFor(() => expect(hold.current()).toBe(false));
  });

  it("asks once for both announcements on a return to the window", async () => {
    const read = vi.fn(() => invitationOwed());
    renderOn(computerServing({ "environment.status": read }), () => [
      useMoveAskHoldsAnnouncements(true),
      useMoveAskHoldsAnnouncements(true),
    ]);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));

    vi.useFakeTimers();
    returnToTheWindow();
    await act(() => vi.advanceTimersByTimeAsync(60_000));

    expect(read).toHaveBeenCalledTimes(2);
  });

  it("re-reads the provider list on a return to the window after settings changed elsewhere", async () => {
    const read = vi.fn(() =>
      environmentStatusFixture({ receivedRevision: 1, appliedRevision: 1 }),
    );
    const listProviders = vi.fn(() => ({ providers: [], native: null }));
    const computer = computerServing({
      "environment.status": read,
      "providers.list": listProviders,
    });
    const hold = renderOn(computer, () => {
      useHostQuery<HostRpcRegistry, "providers.list">({
        cacheKeyIdentity: undefined,
        client: computer.client,
        method: "providers.list",
        params: { native: null },
        options: {},
      });
      return useMoveAskHoldsAnnouncements(true);
    });
    // Released once the first status is on screen: a later revision is compared with it.
    await waitFor(() => {
      expect(hold.current()).toBe(false);
      expect(listProviders).toHaveBeenCalledTimes(1);
    });
    read.mockReturnValue(
      environmentStatusFixture({ receivedRevision: 2, appliedRevision: 2 }),
    );

    returnToTheWindow();

    await waitFor(() => expect(listProviders).toHaveBeenCalledTimes(2));
  });

  it("releases when disabled", () => {
    expect(
      renderHold(
        computerAnswering(
          environmentStatusFixture({
            principal: { kind: "personal" },
            planes: { records: "local", broker: "local", room: "local" },
          }),
        ),
        false,
      ).current(),
    ).toBe(false);
  });
});
