import { afterEach, beforeEach, expect, it } from "vitest";
import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useArtifactReadStateStore } from "@/stores/epics/artifact-read-state-store";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import type {
  ArtifactProjection,
  ChatProjection,
} from "@/stores/epics/open-epic/types";
import { useUnreadArtifactReadTargets } from "../epic-sidebar-panel-filters";

const EPIC_ID = "unread-artifacts";

function spec(id: string, updatedAt: number): ArtifactProjection {
  return {
    id,
    kind: "spec",
    title: id,
    folderName: "",
    parentId: null,
    artifactRoomId: null,
    createdAt: 1,
    updatedAt,
    status: null,
    createdManually: false,
  };
}

function hold(
  chats: ReadonlyArray<ChatProjection>,
  artifacts: ReadonlyArray<ArtifactProjection>,
): void {
  const chatsSlice = {
    allIds: chats.map(({ id }) => id),
    byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
  };
  const artifactsSlice = {
    allIds: artifacts.map(({ id }) => id),
    byId: Object.fromEntries(artifacts.map((item) => [item.id, item])),
  };
  act(() => {
    __getOpenEpicRegistryForTests()
      .peek(EPIC_ID)
      ?.store.setState(({ tree }) => {
        const next = projectTreeSlice(artifactsSlice, chatsSlice);
        // The store keeps the node of an artifact that did not change.
        const nodeById = Object.fromEntries(
          Object.entries(next.nodeById).map(([id, node]) => {
            const held = Object.hasOwn(tree.nodeById, id)
              ? tree.nodeById[id]
              : node;
            return [
              id,
              held.updatedAt === node.updatedAt && held.title === node.title
                ? held
                : node,
            ];
          }),
        );
        return {
          chats: chatsSlice,
          artifacts: artifactsSlice,
          tree: { ...next, nodeById },
        };
      });
  });
}

function InTask(props: { readonly children: ReactNode }): ReactNode {
  return (
    <EpicSessionContext value={__getOpenEpicRegistryForTests().peek(EPIC_ID)}>
      {props.children}
    </EpicSessionContext>
  );
}

beforeEach(() => {
  warmEpic(EPIC_ID, []);
  useArtifactReadStateStore.setState({
    seedAtByEpic: { [EPIC_ID]: 1 },
    lastSeenByArtifact: { [EPIC_ID]: { seen: 5, changed: 5 } },
  });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  useArtifactReadStateStore.setState(
    useArtifactReadStateStore.getInitialState(),
    true,
  );
});

it("lists the unread artifacts, and the same list again while only a chat changes", () => {
  const specs = [spec("seen", 5), spec("changed", 7), spec("never-seen", 2)];
  hold([chatProjection("chat", { title: "Before" })], specs);
  const { result } = renderHook(() => useUnreadArtifactReadTargets(EPIC_ID), {
    wrapper: InTask,
  });
  const first = result.current;
  expect(first).toEqual([
    { id: "changed", updatedAt: 7 },
    { id: "never-seen", updatedAt: 2 },
  ]);

  hold([chatProjection("chat", { title: "After" })], specs);
  expect(result.current).toBe(first);

  act(() => {
    useArtifactReadStateStore.getState().markRead(EPIC_ID, "changed", 7);
  });
  expect(result.current).toEqual([{ id: "never-seen", updatedAt: 2 }]);

  hold([], [spec("seen", 9), spec("changed", 7), spec("never-seen", 2)]);
  expect(result.current).toEqual([
    { id: "seen", updatedAt: 9 },
    { id: "never-seen", updatedAt: 2 },
  ]);
});
