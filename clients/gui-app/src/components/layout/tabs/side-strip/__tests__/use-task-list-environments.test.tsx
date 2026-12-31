import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useHostLocalTasksStore } from "@/stores/layout/host-local-tasks-store";
import type { TaskListEnvironmentOption } from "../task-list-grouping";
import { useTaskListEnvironmentsRead } from "../use-task-list-environments";

const APP_HOST = "app-host";
const OTHER_HOST = "other-host";
const USER = "user-1";

const world = vi.hoisted(() => ({
  /** The environment directory's answer; `undefined` while it has not answered. */
  directory: undefined as
    | { readonly environments: readonly object[] }
    | undefined,
  labels: new Map<string, string>(),
}));

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({ data: world.directory }),
}));
// The app is on a computer of its own, which the list must not group by itself.
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => APP_HOST,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostBinding: () => ({
    directory: {
      findById: (hostId: string) => {
        const label = world.labels.get(hostId);
        return label === undefined ? null : { hostId, label };
      },
      onChange: () => ({ dispose: () => undefined }),
    },
  }),
}));

const PERSONAL: EnvironmentDescriptorV11 = {
  environmentId: "env-personal",
  ownerKind: "user",
  ownerId: USER,
  roomId: "room-personal",
  label: "Personal",
  effectiveRole: "owner",
  kind: "personal",
  hostCount: 1,
  providerHandle: null,
};

function ids(environments: readonly TaskListEnvironmentOption[]): string[] {
  return environments.map(({ id }) => id);
}

beforeEach(() => {
  world.directory = undefined;
  world.labels = new Map([
    [APP_HOST, "Ada's Mac"],
    [OTHER_HOST, "Bo's PC"],
  ]);
  useAuthStore.setState({
    profile: { userId: USER, userName: "ada", email: "ada@example.com" },
    shareableTeams: [{ teamId: "org-acme", slug: "acme", avatarUrl: null }],
  });
});

afterEach(() => {
  useHostLocalTasksStore.setState(
    useHostLocalTasksStore.getInitialState(),
    true,
  );
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useAuthStore.setState({ profile: null, shareableTeams: [] });
  window.localStorage.clear();
});

describe("useTaskListEnvironmentsRead", () => {
  it("has a computer's group only while the list files a task under it, the app's own computer included", () => {
    world.directory = { environments: [PERSONAL] };
    const { result } = renderHook(() => useTaskListEnvironmentsRead());
    expect(result.current.answered).toBe(true);
    expect(ids(result.current.environments)).toEqual(["personal"]);

    act(() => {
      useHostLocalTasksStore
        .getState()
        .reportLocalGroupHosts("list-a", [APP_HOST, OTHER_HOST]);
    });
    expect(
      result.current.environments.map(({ id, label }) => [id, label]),
    ).toEqual([
      ["personal", "Personal"],
      [`local:${APP_HOST}`, "Ada's Mac"],
      [`local:${OTHER_HOST}`, "Bo's PC"],
    ]);

    act(() => {
      useHostLocalTasksStore.getState().forgetLocalGroupHosts("list-a");
    });
    expect(ids(result.current.environments)).toEqual(["personal"]);
  });

  it("gives no team an option while the directory has not answered, for an open new task, and gives one to a team a send went to", () => {
    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId("open-new-task", null);
    useLandingDraftStore.getState().setDraftIntro(draftId, {
      kind: "task",
      badgeColor: null,
      openedAt: 1,
      accountId: USER,
      hostId: APP_HOST,
    });
    const { result } = renderHook(() => useTaskListEnvironmentsRead());
    expect(result.current.answered).toBe(false);
    expect(ids(result.current.environments)).toEqual(["personal"]);

    act(() => {
      useHostLocalTasksStore
        .getState()
        .beginTaskSync(USER, "sent-task", APP_HOST, {
          teamId: "org-acme",
          environmentId: "env-acme",
        });
    });

    expect(
      result.current.environments.map(({ id, ownerId, bucket, label }) => ({
        id,
        ownerId,
        bucket,
        label,
      })),
    ).toEqual([
      { id: "personal", ownerId: null, bucket: "personal", label: "Personal" },
      { id: "env-acme", ownerId: "org-acme", bucket: "team", label: "acme" },
    ]);
  });
});
