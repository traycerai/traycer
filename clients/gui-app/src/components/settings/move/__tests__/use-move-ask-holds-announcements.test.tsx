import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import {
  useThisComputer,
  type ThisComputer,
} from "@/components/settings/move/this-computer";
import {
  useMoveInvitation,
  type MoveInvitation,
} from "@/components/settings/move/use-move-invitation";
import {
  profile,
  provider,
} from "@/components/settings/panels/permissions/__tests__/judge-test-support";
import {
  publishOnboardingToast,
  retireOnboardingReminder,
} from "@/lib/toast/onboarding-reminder-toast";
import { useMoveAskHoldsAnnouncements } from "@/components/settings/move/use-move-ask-holds-announcements";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
import {
  openMoveDialog,
  useOnePlanMoveStore,
} from "@/stores/settings/one-plan-move-store";

const HOST_ID = "local-host";

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  useMoveSheetStore.getState().closeSheet();
  useOnePlanMoveStore.setState({
    request: null,
    keptLocalHostIds: new Set(),
    keptLocalByAccount: {},
  });
  useOnboardingStore.setState({ moveInvitationAnswered: false });
  retireOnboardingReminder();
  agent = "authenticated";
  agentReads = 0;
  agentGate = Promise.resolve();
  queryClient = newQueryClient();
  activeComputer = { hostId: null, hostName: "this computer", client: null };
});

function renderHold(
  computer: ThisComputer,
  enabled: boolean,
): {
  readonly current: () => boolean;
  /** Every answer about the invitation so far, in order. */
  readonly invitations: readonly MoveInvitation[];
} {
  activeComputer = computer;
  const invitations: MoveInvitation[] = [];
  const { result } = renderHook(
    () => {
      invitations.push(useMoveInvitation(useThisComputer(), enabled));
      return useMoveAskHoldsAnnouncements(enabled);
    },
    {
      wrapper: (props: { readonly children: ReactNode }): ReactNode => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    },
  );
  return { current: () => result.current, invitations };
}

function newQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

let queryClient = newQueryClient();

/* These hooks use the same local-host boundaries as the neighboring move tests. */
let activeComputer: ThisComputer = {
  hostId: null,
  hostName: "this computer",
  client: null,
};

/** This computer's own coding agent, as the host lists it. */
let agent: "authenticated" | "unauthenticated" | "unreadable" = "authenticated";
let agentReads = 0;
let agentGate: Promise<void> = Promise.resolve();

function computerAnswering(status: EnvironmentStatusResponseV14): ThisComputer {
  const { client } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "environment.status": () => status,
      "providers.list": async () => {
        agentReads += 1;
        await agentGate;
        if (agent === "unreadable") throw new Error("providers read failed");
        const own = profile("ambient", "ambient");
        return {
          native: null,
          providers: [
            provider("codex", [
              { ...own, auth: { ...own.auth, status: agent } },
            ]),
          ],
        };
      },
    },
  });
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

    await waitFor(() => expect(hold.invitations.at(-1)).toBe("asked"));
    expect(hold.current()).toBe(true);
  });

  it("does not answer from a kept list while it is read again", async () => {
    const computer = computerAnswering(
      environmentStatusFixture({
        principal: { kind: "personal" },
        planes: { records: "local", broker: "local", room: "local" },
      }),
    );
    agent = "unauthenticated";
    const before = renderHold(computer, true);
    await waitFor(() => expect(before.current()).toBe(false));
    cleanup();

    agent = "authenticated";
    const gate = Promise.withResolvers<void>();
    agentGate = gate.promise;
    await queryClient.invalidateQueries();
    const hold = renderHold(computer, true);
    await waitFor(() => expect(agentReads).toBe(2));
    expect(hold.current()).toBe(true);

    gate.resolve();
    await waitFor(() => expect(hold.invitations.at(-1)).toBe("asked"));
    expect(hold.invitations).not.toContain("not_asked");
  });

  it("asks nothing on a kept sign-in whose new read failed", async () => {
    const computer = computerAnswering(
      environmentStatusFixture({
        principal: { kind: "personal" },
        planes: { records: "local", broker: "local", room: "local" },
      }),
    );
    const before = renderHold(computer, true);
    await waitFor(() => expect(before.invitations.at(-1)).toBe("asked"));
    cleanup();

    agent = "unreadable";
    await queryClient.invalidateQueries();
    const hold = renderHold(computer, true);
    expect(hold.current()).toBe(true);

    await waitFor(() => expect(hold.current()).toBe(false));
    expect(hold.invitations).not.toContain("asked");
  });

  it("keeps an answer from a fresh list while a later read is under way", async () => {
    const computer = computerAnswering(
      environmentStatusFixture({
        principal: { kind: "personal" },
        planes: { records: "local", broker: "local", room: "local" },
      }),
    );
    const before = renderHold(computer, true);
    await waitFor(() => expect(before.invitations.at(-1)).toBe("asked"));
    cleanup();

    const hold = renderHold(computer, true);
    await waitFor(() => expect(hold.invitations.at(-1)).toBe("asked"));
    expect(agentReads).toBe(1);
    const answers = hold.invitations.length;
    const gate = Promise.withResolvers<void>();
    agentGate = gate.promise;
    act(() => {
      void queryClient.invalidateQueries();
    });

    // Rendered again with only the held list still being read.
    await waitFor(() => {
      expect(agentReads).toBe(2);
      expect(queryClient.isFetching()).toBe(1);
      expect(hold.invitations.length).toBeGreaterThan(answers);
    });
    expect(hold.invitations.slice(answers)).not.toContain("pending");
    expect(hold.invitations.at(-1)).toBe("asked");

    gate.resolve();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(hold.invitations.slice(answers)).not.toContain("pending");
  });

  it.each(["unauthenticated", "unreadable"] as const)(
    "lets the announcements through while the move is not asked: the coding agent is %s",
    async (status) => {
      agent = status;
      const hold = renderHold(
        computerAnswering(
          environmentStatusFixture({
            principal: { kind: "personal" },
            planes: { records: "local", broker: "local", room: "local" },
          }),
        ),
        true,
      );
      expect(hold.current()).toBe(true);

      await waitFor(() => expect(hold.current()).toBe(false));

      act(() => {
        publishOnboardingToast("invitation", "user", HOST_ID);
      });
      expect(hold.current()).toBe(true);
      act(retireOnboardingReminder);
      expect(hold.current()).toBe(false);
    },
  );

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
    cleanup();
    queryClient = newQueryClient();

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
