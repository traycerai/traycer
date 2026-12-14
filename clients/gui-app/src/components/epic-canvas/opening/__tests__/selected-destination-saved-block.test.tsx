import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type {
  OpenViewPage,
  OpenViewServerFrame,
} from "@traycer/protocol/host/open-view";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import {
  clearWorkspaceFileRevealTarget,
  setWorkspaceFileRevealTarget,
} from "@/stores/epics/canvas/workspace-file-reveal-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  TaskAdmission,
  TaskPresentationContext,
} from "@/lib/registries/task-presentation";
import {
  positionKey,
  rememberPosition,
} from "../../renderers/record-opening-resource";
import { SelectedDestination } from "../selected-destination";

const EPIC_ID = "selected-saved-block-epic";
const HOST_ID = "selected-saved-block-host";
const USER_ID = "selected-saved-block-user";
const INSTANCE_ID = "selected-saved-block-instance";
const REVISION = "a".repeat(64);
const TARGET = `${REVISION}/block:30`;
let activeTask: TaskAdmission | null = null;

vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => null,
}));
vi.mock("@/lib/bots-in-tasks/use-chat-powers", async (load) => ({
  ...(await load<typeof import("@/lib/bots-in-tasks/use-chat-powers")>()),
  useChatPowers: () => "unknown",
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: () => null,
  useEpicStore: (
    selector: (state: {
      isDirty: boolean;
      unsyncedQueueSize: number;
    }) => unknown,
  ) => selector({ isDirty: false, unsyncedQueueSize: 0 }),
}));
vi.mock("@/lib/epic-selectors", () => ({
  useHeldEpicArtifactBody: () => null,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryListQuery: () => ({ data: [] }),
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => vi.fn(),
}));
vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientBindingFor: () => null,
}));
vi.mock("@/components/epic-canvas/tile-find/tile-find-scope", () => ({
  TileFindScope: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/epic-canvas/tile-minimap/tile-minimap-scope", () => ({
  TileMinimapScope: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/links/link-target-provider", () => ({
  LinkTargetProvider: ({ children }: { children: ReactNode }) => children,
}));

function taskFrame(kind: "reserved" | "granted"): OpenViewServerFrame {
  const binding = { attemptId: "task-attempt", viewId: "task-view" };
  if (kind === "reserved")
    return {
      kind,
      hasBinaryPayload: false,
      binding,
      subscriberId: "task-subscriber",
      readId: null,
      preview: null,
    };
  return {
    kind,
    hasBinaryPayload: false,
    binding,
    sequence: 0,
    remainingMs: 10_000,
    canDraft: false,
    home: { kind: "local", hostId: HOST_ID, generation: 1 },
    environmentId: null,
  };
}

function artifactFrame(
  kind: "reserved" | "granted",
  binding: { attemptId: string; viewId: string },
): OpenViewServerFrame {
  if (kind === "reserved")
    return {
      kind,
      hasBinaryPayload: false,
      binding,
      subscriberId: "artifact-subscriber",
      readId: null,
      preview: 1,
    };
  return {
    kind,
    hasBinaryPayload: false,
    binding,
    sequence: 0,
    remainingMs: 10_000,
    canDraft: false,
    home: { kind: "local", hostId: HOST_ID, generation: 1 },
    environmentId: null,
  };
}

function savedBlockOffer(binding: {
  attemptId: string;
  viewId: string;
}): OpenViewServerFrame {
  const page: OpenViewPage = {
    cut: {
      revision: REVISION,
      anchor: TARGET,
      anchorOrdinal: 30,
      window: 0,
      empty: false,
    },
    content: {
      kind: "artifact",
      text: "Saved block fixture",
      truncated: true,
      rows: [{ id: "block:30", text: "Saved section from checked source" }],
    },
    before: "previous-blocks",
    after: "next-blocks",
  };
  return {
    kind: "offer",
    hasBinaryPayload: false,
    binding,
    offerId: "artifact-offer",
    page,
  };
}

afterEach(() => {
  cleanup();
  activeTask?.close("test complete");
  activeTask = null;
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
  vi.useRealTimers();
});

beforeEach(() => {
  vi.useFakeTimers();
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: USER_ID,
      userName: "Saved block test",
      email: "saved-block@example.test",
    },
    contextMetadata: { userId: USER_ID, username: "saved-block-test" },
  });
});

function mountUnderGrant(node: EpicCanvasTileRef) {
  const client = new FakeStreamClient(true);
  const task = new TaskAdmission({
    epicId: EPIC_ID,
    hostId: HOST_ID,
    userId: USER_ID,
    transport: null,
    retained: client,
    changed: () => undefined,
  });
  activeTask = task;
  const taskSession = client.sessions[0];
  taskSession.negotiatedSchemaVersion = { major: 1, minor: 0 };
  taskSession.emit(taskFrame("reserved"), null);
  taskSession.emit(taskFrame("granted"), null);

  const destination = {
    epicId: EPIC_ID,
    viewTabId: "saved-block-tab",
    tileId: "saved-block-pane",
    node,
    isActive: true,
    taskStatus: "granted" as const,
    taskReady: false,
    taskRetry: vi.fn(),
    taskStart: performance.now(),
    journey: 1,
  };
  const view = render(
    <TaskPresentationContext value={task.presentation}>
      <SelectedDestination {...destination} />
    </TaskPresentationContext>,
  );
  return { client, task, taskSession, view };
}

const tile = {
  id: "checked",
  instanceId: INSTANCE_ID,
  hostId: HOST_ID,
  name: "Selected",
};

describe("SelectedDestination with task readiness held", () => {
  it("keeps an unconfirmed blank out of the resource stream", () => {
    const { client } = mountUnderGrant({ ...tile, type: "blank" });
    expect(client.subscribes.map(({ method }) => method)).toEqual([
      "epic.openView",
    ]);
  });

  it("keeps the same workspace request as the editor consumes a reveal", () => {
    const tab = "saved-block-tab";
    setWorkspaceFileRevealTarget(tab, tile.id, 30, null);
    try {
      const { client } = mountUnderGrant({
        ...tile,
        type: "workspace-file",
        workspacePath: "/work",
        filePath: "note.md",
      });
      expect(client.subscribesAtVersion[1]).toMatchObject({
        method: "epic.openView",
        params: {
          hostId: HOST_ID,
          preview: 1,
          resource: {
            kind: "file",
            workspaceId: "/work",
            path: "note.md",
            target: "30",
          },
        },
      });
      act(() => clearWorkspaceFileRevealTarget(tab, tile.id));
      act(() => setWorkspaceFileRevealTarget(tab, tile.id, 30, null));
      expect(client.sessions).toHaveLength(2);
      expect(client.sessions[1].closed).toBe(false);
      act(() => clearWorkspaceFileRevealTarget(tab, tile.id));
      act(() => setWorkspaceFileRevealTarget(tab, tile.id, 31, null));
      expect(client.sessions[1].closed).toBe(true);
      expect(client.subscribesAtVersion[2].params).toMatchObject({
        resource: { target: "31" },
      });
    } finally {
      act(() => clearWorkspaceFileRevealTarget(tab, tile.id));
    }
  });

  it.each(["git-diff", "pr-detail", "pr-diff"] as const)(
    "binds %s to exactly one production review subscriber with no text preview",
    (type) => {
      const git = type === "git-diff";
      const { client } = mountUnderGrant(
        git
          ? {
              ...tile,
              type,
              repositoryContext: null,
              view: { collapsedFilePaths: [] },
              diff: {
                kind: "bundle",
                bundleGroup: "changes",
                runningDir: "/work",
              },
            }
          : {
              ...tile,
              type,
              owner: "author",
              repo: "project",
              githubHost: "github.com",
              prNumber: 12,
              view: { collapsedFileKeys: [] },
            },
      );
      const pane = client.sessions[1];
      pane.negotiatedSchemaVersion = { major: 1, minor: 0 };
      const binding = { attemptId: "review-attempt", viewId: "review-view" };
      expect(client.subscribesAtVersion[1]).toMatchObject({
        method: "epic.openView",
        params: {
          hostId: HOST_ID,
          preview: null,
          resource: { kind: git ? "diff" : "pr" },
        },
      });
      act(() =>
        pane.emit(
          {
            kind: "reserved",
            hasBinaryPayload: false,
            binding,
            subscriberId: "review",
            preview: null,
            readId: null,
          },
          null,
        ),
      );
      expect(client.subscribes).toHaveLength(3);
      expect(client.subscribesAtVersion[2]).toMatchObject({
        method: git ? "git.subscribeStatus" : "pr.subscribeDetail",
        schemaVersion: { major: 1, minor: git ? 4 : 1 },
        params: { opening: binding },
      });
    },
  );

  it("shows the selected saved block from the control stream while task handle readiness is held", () => {
    rememberPosition(positionKey(INSTANCE_ID), { anchor: TARGET, offset: 0 });
    const node = makeOpenableNodeRef({
      ...tile,
      type: "spec",
      id: "artifact-saved-block",
    });
    const { client, task, taskSession, view } = mountUnderGrant(node);

    expect(client.sessions).toHaveLength(2);
    const artifactSession = client.sessions[1];
    artifactSession.negotiatedSchemaVersion = { major: 1, minor: 0 };
    const request = client.subscribesAtVersion[1]?.params;
    expect(request).toMatchObject({
      resource: { kind: "artifact", artifactId: node.id, target: TARGET },
      preview: 1,
    });
    const binding = { attemptId: "artifact-attempt", viewId: "artifact-view" };
    act(() => {
      artifactSession.emit(artifactFrame("reserved", binding), null);
      artifactSession.emit(artifactFrame("granted", binding), null);
      artifactSession.emit(savedBlockOffer(binding), null);
    });

    expect(screen.getByText("Saved section from checked source")).toBeTruthy();
    expect(task.presentation.ready).toBe(false);
    expect(taskSession.closed).toBe(false);
    expect(artifactSession.closed).toBe(false);

    view.unmount();
  });
});
