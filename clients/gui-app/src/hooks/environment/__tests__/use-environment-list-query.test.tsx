import type { ReactNode } from "react";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import {
  advanceEnvironmentTime,
  startEnvironmentListClock,
} from "./environment-list-test-clock";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import { useConfigurationRevision } from "@/hooks/environment/use-configuration-revision";
import { useChatTileHostLabel } from "@/components/epic-canvas/renderers/use-chat-tile-host-label";
import {
  UNNAMED_HOST_LABEL,
  type HostReachability,
} from "@/hooks/agent/use-host-reachability";
import { useChatOwnerAdmits } from "@/hooks/chats/use-chat-owner-admits";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useRereadEnvironmentListOnFocus } from "@/hooks/environment/use-reread-environment-list-on-focus";
import { subscribeSignInReadsReask } from "@/lib/auth/sign-in-moves";
import {
  authnAnswer,
  mountTeamPage,
  poolSource,
  resetTeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";

// The hook, host binding, cloud hook and QueryClient stay real.
const viewer = vi.hoisted(() => ({ current: "" }));

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => viewer.current,
}));

function listFor(label: string): EnvironmentListResponseV11 {
  return {
    environments: [
      {
        environmentId: `env-${label}`,
        ownerKind: "user",
        ownerId: label,
        roomId: `room-${label}`,
        label,
        effectiveRole: "owner",
        kind: "personal",
        hostCount: 0,
        providerHandle: null,
      },
    ],
  };
}

function createFixture() {
  let requests = 0;
  const harness = mountTeamPage(poolSource("admin"), {
    "environment.list": () => {
      requests += 1;
      return listFor(viewer.current);
    },
  });
  // Preserve A's stale entry across unmount so the account partition remains
  // the only reason B cannot observe it.
  harness.queryClient.setDefaultOptions({
    queries: { retry: false, staleTime: 0, gcTime: Infinity },
    mutations: { retry: false },
  });
  return { ...harness, requestCount: () => requests };
}

function setSignedInViewer(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: `${userId}@example.test` },
    contextMetadata: { userId, username: userId },
    shareableTeams: [],
    subscriptionStatus: null,
  });
}

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
    shareableTeams: [],
    subscriptionStatus: null,
  });
  viewer.current = "";
});

describe("useEnvironmentListQuery - per-viewer cache partition", () => {
  it("does not serve viewer A's environments on viewer B's first render", async () => {
    const fixture = createFixture();
    viewer.current = "user-a";
    setSignedInViewer("user-a");
    const first = renderHook(() => useEnvironmentListQuery(true), {
      wrapper: fixture.Wrapper,
    });
    await waitFor(() => {
      expect(first.result.current.data?.environments[0]?.label).toBe("user-a");
    });
    first.unmount();

    // What an identity transition does to the account directory: stale, not dropped.
    await fixture.queryClient.invalidateQueries({
      queryKey: ["host"],
      refetchType: "none",
    });
    viewer.current = "user-b";
    setSignedInViewer("user-b");
    const second = renderHook(() => useEnvironmentListQuery(true), {
      wrapper: fixture.Wrapper,
    });

    expect(second.result.current.data).toBeUndefined();
    await waitFor(() => {
      expect(second.result.current.data?.environments[0]?.label).toBe("user-b");
    });
  });

  it("sends no request while the viewer is unresolved", async () => {
    const fixture = createFixture();
    const { result } = renderHook(() => useEnvironmentListQuery(true), {
      wrapper: fixture.Wrapper,
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(fixture.requestCount()).toBe(0);
    expect(result.current.data).toBeUndefined();
  });
});

describe("useEnvironmentListQuery - the account's teams", () => {
  const acme = { teamId: "team-a", slug: "acme", avatarUrl: null };
  const beta = { teamId: "team-b", slug: "beta", avatarUrl: null };

  function mountTeamDirectory() {
    let reads = 0;
    const harness = mountTeamPage(poolSource("admin"), {});
    harness.auth.listEnvironments = () => {
      reads += 1;
      return Promise.resolve({
        kind: "ok",
        list: {
          environments: [
            {
              environmentId: "env-team-a",
              ownerKind: "organization",
              ownerId: "team-a",
              roomId: "room-team-a",
              label: "Acme",
            },
          ],
        },
      });
    };
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-team-a/members",
      () => authnAnswer(200, { viewer: { effectiveRole: "editor" } }),
    );
    harness.queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: 0, gcTime: Infinity },
      mutations: { retry: false },
    });
    return { ...harness, directoryReads: () => reads };
  }

  function setTeams(teams: (typeof acme)[]): void {
    act(() => useAuthStore.setState({ shareableTeams: teams }));
  }

  it("shows Personal while the shared team summary is still in flight", async () => {
    const fixture = mountTeamDirectory();
    viewer.current = "user-a";
    setSignedInViewer("user-a");
    setTeams([acme]);
    const readTeams = fixture.auth.listEnvironments.bind(fixture.auth);
    fixture.auth.listEnvironments = async () => {
      const teams = await readTeams();
      if (teams.kind !== "ok") return teams;
      return {
        kind: "ok",
        list: {
          environments: [
            ...teams.list.environments,
            {
              environmentId: "mine",
              ownerKind: "user",
              ownerId: "user-a",
              roomId: "my-room",
              label: "Personal",
            },
          ],
        },
      };
    };
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    fixture.cloudResponses.set(
      "GET /api/v3/environments/me/settings-summary",
      async () => {
        started.resolve();
        await release.promise;
        return authnAnswer(200, {
          version: 1,
          summaries: [
            {
              environmentId: "mine",
              effectiveRole: "owner",
              hostCount: 2,
              memberCount: null,
            },
            {
              environmentId: "env-team-a",
              effectiveRole: "admin",
              hostCount: 0,
              memberCount: 4,
            },
          ],
        });
      },
    );
    const { result } = renderHook(
      () => ({
        full: useEnvironmentListQuery(true),
        personal: useEnvironmentListQuery("personal"),
      }),
      { wrapper: fixture.Wrapper },
    );
    await started.promise;
    await waitFor(() =>
      expect(
        result.current.personal.data?.environments.map(
          (row) => row.environmentId,
        ),
      ).toEqual(["mine"]),
    );
    expect(result.current.full.isPending).toBe(true);
    release.resolve();
    await waitFor(() =>
      expect(result.current.full.data?.environments[0]).toMatchObject({
        environmentId: "env-team-a",
        effectiveRole: "admin",
        hostCount: 0,
        memberCount: 4,
      }),
    );
    expect(fixture.directoryReads()).toBe(1);
    expect(
      fixture.cloudRequests.map((req) => new URL(req.url).pathname),
    ).toEqual(["/api/v3/environments/me/settings-summary"]);
  });

  it("rechecks a warm team role on the first configuration revision without repeating the directory", async () => {
    const fixture = mountTeamDirectory();
    viewer.current = "user-a";
    setSignedInViewer("user-a");
    setTeams([acme]);
    fixture.queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: 60_000 },
    });
    let role = "admin";
    fixture.cloudResponses.set(
      "GET /api/v3/environments/me/settings-summary",
      () =>
        authnAnswer(200, {
          version: 1,
          summaries: [
            {
              environmentId: "env-team-a",
              hostCount: 0,
              effectiveRole: role,
              memberCount: 1,
            },
          ],
        }),
    );
    fixture.cloudResponses.set(
      "GET /api/v3/environments/env-team-a/revision",
      () => authnAnswer(200, { revision: "2" }),
    );
    const { result, rerender } = renderHook(
      (open: boolean) => {
        const list = useEnvironmentListQuery(true);
        useConfigurationRevision(open ? "env-team-a" : null, "team");
        return list.data?.environments[0]?.effectiveRole;
      },
      { initialProps: false, wrapper: fixture.Wrapper },
    );
    await waitFor(() => expect(result.current).toBe("admin"));
    role = "viewer";
    rerender(true);
    await waitFor(() => expect(result.current).toBe("viewer"));
    expect(fixture.directoryReads()).toBe(1);
  });

  it("lists a team degraded until the account names it, then reads the list again", async () => {
    const fixture = mountTeamDirectory();
    viewer.current = "user-a";
    setSignedInViewer("user-a");
    const { result } = renderHook(() => useEnvironmentListQuery(true), {
      wrapper: fixture.Wrapper,
    });

    await waitFor(() => {
      expect(result.current.data?.environments[0]).toMatchObject({
        providerHandle: null,
        effectiveRole: "viewer",
      });
    });
    expect(fixture.directoryReads()).toBe(1);

    setTeams([acme]);

    await waitFor(() => {
      expect(result.current.data?.environments[0]).toMatchObject({
        providerHandle: "acme",
        effectiveRole: "editor",
      });
    });
    expect(fixture.directoryReads()).toBe(2);
  });

  it("reads again for a changed set of teams, and not for the same set written again or reordered", async () => {
    const fixture = mountTeamDirectory();
    viewer.current = "user-a";
    setSignedInViewer("user-a");
    const { result } = renderHook(() => useEnvironmentListQuery(true), {
      wrapper: fixture.Wrapper,
    });
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    setTeams([acme, beta]);
    await waitFor(() => expect(fixture.directoryReads()).toBe(2));
    await waitFor(() => expect(result.current.isFetching).toBe(false));

    setTeams([{ ...acme }, { ...beta }]);
    expect(result.current.isFetching).toBe(false);
    setTeams([beta, acme]);
    expect(result.current.isFetching).toBe(false);

    expect(fixture.directoryReads()).toBe(2);
  });
});

describe("useEnvironmentListQuery - error retry pause and recovery", () => {
  function mountFailingListFixture() {
    let reads = 0;
    let allowed = false;
    const bearerListeners = new Set<(bearerChanged: boolean) => void>();
    const harness = mountTeamPage(poolSource("admin"), {});
    const realProvider = harness.auth.getRequestContextProvider();
    const originalOnBearerRotated =
      realProvider.onBearerRotated.bind(realProvider);
    realProvider.onBearerRotated = (
      listener: (bearerChanged: boolean) => void,
    ) => {
      bearerListeners.add(listener);
      const unsub = originalOnBearerRotated(listener);
      return () => {
        bearerListeners.delete(listener);
        unsub();
      };
    };
    harness.auth.currentAuthEra = () => ({
      identity: viewer.current || null,
      credentialGeneration: 1,
    });
    harness.auth.listEnvironments = () => {
      reads += 1;
      if (!allowed) return Promise.resolve({ kind: "unauthorized" as const });
      return Promise.resolve({
        kind: "ok" as const,
        list: {
          environments: [
            {
              environmentId: "env-mine",
              ownerKind: "user" as const,
              ownerId: "user-a",
              roomId: "room-mine",
              label: "Personal",
            },
          ],
        },
      });
    };
    harness.cloudResponses.set(
      "GET /api/v3/environments/me/settings-summary",
      () =>
        authnAnswer(200, {
          version: 1,
          summaries: [
            {
              environmentId: "env-mine",
              effectiveRole: "owner",
              hostCount: 1,
              memberCount: null,
            },
          ],
        }),
    );
    harness.queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: 60_000, gcTime: Infinity },
      mutations: { retry: false },
    });
    const stopReask = subscribeSignInReadsReask({
      auth: harness.auth,
      queryClient: harness.queryClient,
    });
    return {
      ...harness,
      reads: () => reads,
      allow: () => {
        allowed = true;
      },
      deny: () => {
        allowed = false;
      },
      moveSignIn: () => {
        for (const listener of [...bearerListeners]) listener(true);
      },
      stopReask,
    };
  }

  it.each(["success", "error"] as const)(
    "keeps the same team list enabled after %s when a chat leaves rest",
    async (status) => {
      startEnvironmentListClock();
      const fixture = mountFailingListFixture();
      try {
        viewer.current = "user-a";
        setSignedInViewer("user-a");
        if (status === "success") fixture.allow();
        const reader = renderHook(
          (atRest: boolean) =>
            useEnvironmentListQuery(atRest ? "at-once" : true),
          { wrapper: fixture.Wrapper, initialProps: true },
        );
        await advanceEnvironmentTime(1_000);
        expect(reader.result.current.status).toBe(status);
        expect(fixture.reads()).toBe(1);
        reader.rerender(false);
        expect(reader.result.current.isEnabled).toBe(true);
        fixture.allow();
        await advanceEnvironmentTime(5_000);
        reader.rerender(true);
        await advanceEnvironmentTime(5_000);
        expect(fixture.reads()).toBe(1);
        reader.rerender(false);
        await advanceEnvironmentTime(30_000);
        expect(fixture.reads()).toBe(1);
      } finally {
        fixture.stopReask();
      }
    },
  );

  it("shares the last directory failure across full and Personal at-once readers", async () => {
    startEnvironmentListClock();
    const fixture = mountFailingListFixture();
    try {
      viewer.current = "user-a";
      setSignedInViewer("user-a");
      const full = renderHook(() => useEnvironmentListQuery("at-once"), {
        wrapper: fixture.Wrapper,
      });
      await advanceEnvironmentTime(10_000);
      expect(full.result.current.isError).toBe(true);
      expect(fixture.reads()).toBe(1);
      const personal = renderHook(
        () => useEnvironmentListQuery("personal-at-once"),
        { wrapper: fixture.Wrapper },
      );
      await advanceEnvironmentTime(1);
      expect(personal.result.current.isError).toBe(true);
      await advanceEnvironmentTime(19_999);
      expect(fixture.reads()).toBe(2);
      fixture.allow();
      await advanceEnvironmentTime(11_000);
      expect(fixture.reads()).toBe(3);
      for (const reader of [full, personal]) {
        expect(reader.result.current.data?.environments[0]?.environmentId).toBe(
          "env-mine",
        );
      }
    } finally {
      fixture.stopReask();
    }
  });

  it("does not retry an at-once environment list while its tab body is unselected", async () => {
    startEnvironmentListClock();
    const fixture = mountFailingListFixture();
    try {
      viewer.current = "user-a";
      setSignedInViewer("user-a");
      const hiddenTab = (props: {
        readonly children: ReactNode;
      }): ReactNode => (
        <fixture.Wrapper>
          <TabBodySelectedContext value={false}>
            {props.children}
          </TabBodySelectedContext>
        </fixture.Wrapper>
      );
      const mounted = renderHook(() => useEnvironmentListQuery("at-once"), {
        wrapper: hiddenTab,
      });
      await advanceEnvironmentTime(1_000);
      expect(mounted.result.current.isError).toBe(true);
      fixture.allow();
      await advanceEnvironmentTime(30_000);
      expect(fixture.reads()).toBe(1);
    } finally {
      fixture.stopReask();
    }
  });

  it("pauses mount retries for 30 s across 10 remounts and recovers when sign-in moves while open", async () => {
    const fixture = mountFailingListFixture();
    try {
      viewer.current = "user-a";
      setSignedInViewer("user-a");

      const first = renderHook(() => useEnvironmentListQuery(true), {
        wrapper: fixture.Wrapper,
      });
      await waitFor(() => expect(first.result.current.isError).toBe(true));
      const afterFirst = fixture.reads();
      expect(afterFirst).toBe(1);

      // 10 additional mounts within 30 s send zero extra reads.
      for (let i = 0; i < 10; i += 1) {
        const extra = renderHook(() => useEnvironmentListQuery(true), {
          wrapper: fixture.Wrapper,
        });
        await act(async () => {
          await Promise.resolve();
        });
        extra.unmount();
      }
      expect(fixture.reads()).toBe(afterFirst);

      // When sign-in moves while mounted, the list recovers at once.
      fixture.allow();
      act(() => fixture.moveSignIn());
      await waitFor(() =>
        expect(first.result.current.data?.environments[0]?.environmentId).toBe(
          "env-mine",
        ),
      );
    } finally {
      fixture.stopReask();
    }
  });

  it("recovers immediately when sign-in moves while the list is closed and it reopens within 30 s", async () => {
    const fixture = mountFailingListFixture();
    try {
      viewer.current = "user-a";
      setSignedInViewer("user-a");

      const first = renderHook(() => useEnvironmentListQuery(true), {
        wrapper: fixture.Wrapper,
      });
      await waitFor(() => expect(first.result.current.isError).toBe(true));
      first.unmount();

      fixture.allow();
      act(() => fixture.moveSignIn());

      const reopened = renderHook(() => useEnvironmentListQuery(true), {
        wrapper: fixture.Wrapper,
      });
      await waitFor(() =>
        expect(
          reopened.result.current.data?.environments[0]?.environmentId,
        ).toBe("env-mine"),
      );
    } finally {
      fixture.stopReask();
    }
  });

  it("recovers on manual Try again (refetch) and on window focus", async () => {
    // 1. Manual refetch
    {
      const fixture = mountFailingListFixture();
      try {
        viewer.current = "user-a";
        setSignedInViewer("user-a");

        const mounted = renderHook(() => useEnvironmentListQuery(true), {
          wrapper: fixture.Wrapper,
        });
        await waitFor(() => expect(mounted.result.current.isError).toBe(true));

        fixture.allow();
        await act(async () => {
          await mounted.result.current.refetch();
        });
        await waitFor(() =>
          expect(
            mounted.result.current.data?.environments[0]?.environmentId,
          ).toBe("env-mine"),
        );
      } finally {
        fixture.stopReask();
      }
    }

    // 2. Window focus re-read
    {
      const fixture = mountFailingListFixture();
      try {
        viewer.current = "user-a";
        setSignedInViewer("user-a");

        const mounted = renderHook(
          () => {
            useRereadEnvironmentListOnFocus(true);
            return useEnvironmentListQuery(true);
          },
          { wrapper: fixture.Wrapper },
        );
        await waitFor(() => expect(mounted.result.current.isError).toBe(true));

        fixture.allow();
        act(() => {
          window.dispatchEvent(new Event("focus"));
        });
        await waitFor(() =>
          expect(
            mounted.result.current.data?.environments[0]?.environmentId,
          ).toBe("env-mine"),
        );
      } finally {
        fixture.stopReask();
      }
    }
  });

  it("recovers on a later mount after 30 s when the server allows requests again without a sign-in move", async () => {
    const nowSpy = vi.spyOn(Date, "now");
    let now = 1_800_000_000_000;
    nowSpy.mockImplementation(() => now);
    const fixture = mountFailingListFixture();
    try {
      viewer.current = "user-a";
      setSignedInViewer("user-a");

      const first = renderHook(() => useEnvironmentListQuery(true), {
        wrapper: fixture.Wrapper,
      });
      await waitFor(() => expect(first.result.current.isError).toBe(true));
      first.unmount();
      expect(fixture.reads()).toBe(1);

      // Before 30 s: remount does not retry.
      fixture.allow();
      now += 15_000;
      const tooSoon = renderHook(() => useEnvironmentListQuery(true), {
        wrapper: fixture.Wrapper,
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(fixture.reads()).toBe(1);
      tooSoon.unmount();

      // Past 30 s: remount retries and recovers with no sign-in move.
      now += 20_000;
      const later = renderHook(() => useEnvironmentListQuery(true), {
        wrapper: fixture.Wrapper,
      });
      await waitFor(() =>
        expect(later.result.current.data?.environments[0]?.environmentId).toBe(
          "env-mine",
        ),
      );
      expect(fixture.reads()).toBe(2);
    } finally {
      nowSpy.mockRestore();
      fixture.stopReask();
    }
  });

  it("recovers within 30 s after sign-in moves even when a passive disabled reader stays mounted", async () => {
    const fixture = mountFailingListFixture();
    try {
      viewer.current = "user-a";
      setSignedInViewer("user-a");

      const passive = renderHook(() => useEnvironmentListQuery(false), {
        wrapper: fixture.Wrapper,
      });
      const first = renderHook(() => useEnvironmentListQuery(true), {
        wrapper: fixture.Wrapper,
      });
      await waitFor(() => expect(first.result.current.isError).toBe(true));
      first.unmount();

      fixture.allow();
      act(() => fixture.moveSignIn());

      const reopened = renderHook(() => useEnvironmentListQuery(true), {
        wrapper: fixture.Wrapper,
      });
      await waitFor(() =>
        expect(
          reopened.result.current.data?.environments[0]?.environmentId,
        ).toBe("env-mine"),
      );
      expect(passive.result.current.data?.environments[0]?.environmentId).toBe(
        "env-mine",
      );
    } finally {
      fixture.stopReask();
    }
  });

  it("pauses mount retries for 30 s in personal mode across 10 remounts", async () => {
    const fixture = mountFailingListFixture();
    try {
      viewer.current = "user-a";
      setSignedInViewer("user-a");

      const first = renderHook(() => useEnvironmentListQuery("personal"), {
        wrapper: fixture.Wrapper,
      });
      await waitFor(() => expect(first.result.current.isError).toBe(true));
      expect(fixture.reads()).toBe(1);

      for (let i = 0; i < 10; i += 1) {
        const extra = renderHook(() => useEnvironmentListQuery("personal"), {
          wrapper: fixture.Wrapper,
        });
        await act(async () => {
          await Promise.resolve();
        });
        extra.unmount();
      }
      expect(fixture.reads()).toBe(1);
    } finally {
      fixture.stopReask();
    }
  });

  it("keeps enabled steady in useChatTileHostLabel across 10 reachability flaps after a failure", async () => {
    const fixture = mountFailingListFixture();
    try {
      viewer.current = "user-a";
      setSignedInViewer("user-a");

      const unreachable: HostReachability = {
        status: "unreachable",
        hostLabel: UNNAMED_HOST_LABEL,
        unavailability: "offline",
        basis: "directory",
        hostKind: "unknown",
      };
      const reachable: HostReachability = {
        status: "reachable",
        hostLabel: "Laptop",
        unavailability: null,
        basis: "directory",
        hostKind: "local",
      };

      const hook = renderHook(
        ({ reachability }: { reachability: HostReachability }) =>
          useChatTileHostLabel(reachability, "host-a"),
        {
          wrapper: fixture.Wrapper,
          initialProps: { reachability: unreachable },
        },
      );
      await waitFor(() => expect(fixture.reads()).toBe(1));
      await waitFor(() =>
        expect(
          fixture.queryClient
            .getQueryCache()
            .findAll()
            .some((q) => q.state.status === "error"),
        ).toBe(true),
      );

      for (let i = 0; i < 10; i += 1) {
        hook.rerender({ reachability: reachable });
        await act(async () => {
          await Promise.resolve();
        });
        hook.rerender({ reachability: unreachable });
        await act(async () => {
          await Promise.resolve();
        });
      }
      expect(fixture.reads()).toBe(1);
    } finally {
      fixture.stopReask();
    }
  });

  it("gives a team member the message box at once when a resting team chat is reopened within 30 s of a failed read", async () => {
    const fixture = mountFailingListFixture();
    let teamsAnswer = false;
    fixture.auth.listEnvironments = () =>
      Promise.resolve(
        teamsAnswer
          ? {
              kind: "ok" as const,
              list: {
                environments: [
                  {
                    environmentId: "env-team-a",
                    ownerKind: "organization" as const,
                    ownerId: "team-a",
                    roomId: "room-team-a",
                    label: "Acme",
                  },
                ],
              },
            }
          : { kind: "unauthorized" as const },
      );
    fixture.cloudResponses.set(
      "GET /api/v3/environments/me/settings-summary",
      () =>
        authnAnswer(200, {
          version: 1,
          summaries: [
            {
              environmentId: "env-team-a",
              effectiveRole: "editor",
              hostCount: 1,
              memberCount: null,
            },
          ],
        }),
    );
    try {
      viewer.current = "user-a";
      setSignedInViewer("user-a");
      const openTile = () =>
        renderHook(() => useChatOwnerAdmits("env-team-a", true), {
          wrapper: fixture.Wrapper,
        });

      const first = openTile();
      await waitFor(() =>
        expect(
          fixture.queryClient
            .getQueryCache()
            .findAll()
            .some((q) => q.state.status === "error"),
        ).toBe(true),
      );
      expect(first.result.current).toBe(false);
      first.unmount();

      teamsAnswer = true;
      const reopened = openTile();
      await waitFor(() => expect(reopened.result.current).toBe(true));
    } finally {
      fixture.stopReask();
    }
  });

  it("pauses mount refetches for 30 s after a failed stale refetch while keeping cached data", async () => {
    let now = 1_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    const fixture = mountFailingListFixture();
    try {
      viewer.current = "user-a";
      setSignedInViewer("user-a");
      fixture.allow();

      const first = renderHook(() => useEnvironmentListQuery(true), {
        wrapper: fixture.Wrapper,
      });
      await waitFor(() =>
        expect(first.result.current.data?.environments.length).toBe(1),
      );
      expect(fixture.reads()).toBe(1);
      first.unmount();

      // Advance past the 60 s staleTime so the next mount refetches and fails.
      now += 61_000;
      fixture.deny();
      const staleFail = renderHook(() => useEnvironmentListQuery(true), {
        wrapper: fixture.Wrapper,
      });
      await waitFor(() => expect(staleFail.result.current.isError).toBe(true));
      expect(fixture.reads()).toBe(2);
      expect(staleFail.result.current.data?.environments.length).toBe(1);
      staleFail.unmount();

      // Remounting within 30 s must not fire extra requests despite stale data.
      now += 10_000;
      for (let i = 0; i < 5; i += 1) {
        const extra = renderHook(() => useEnvironmentListQuery(true), {
          wrapper: fixture.Wrapper,
        });
        await act(async () => {
          await Promise.resolve();
        });
        extra.unmount();
      }
      expect(fixture.reads()).toBe(2);

      // Once 30 s pass and the server recovers, a later mount reads afresh.
      now += 21_000;
      fixture.allow();
      const recovered = renderHook(() => useEnvironmentListQuery(true), {
        wrapper: fixture.Wrapper,
      });
      await waitFor(() => expect(recovered.result.current.isError).toBe(false));
      expect(fixture.reads()).toBe(3);
      recovered.unmount();
    } finally {
      nowSpy.mockRestore();
      fixture.stopReask();
    }
  });
});
