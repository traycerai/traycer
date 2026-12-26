/**
 * WHAT a sidebar reparent drop commits.
 *
 * Only an artifact moves: its drop is a `reparent-artifact` write command on
 * the queue, which owns ordering, idempotency and the rejected/superseded
 * lifecycle. A chat is never nested, nor moved to the top level, by a drag,
 * so its drop commits nothing at all.
 *
 * The registry module is the seam: the commit reads the live epic session
 * imperatively through it, so stubbing it is what lets a drop be committed
 * without an app shell.
 */
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { sidebarDragBinding } from "@/components/epic-canvas/dnd/sidebar-index-drag";
import { forwardWriteSubmission } from "@/stores/epics/open-epic/test-support/write-admission-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TreeNode, TreeSlice } from "@/stores/epics/open-epic/types";
import { appLogger } from "@/lib/logger";

const seam = vi.hoisted(() => {
  // Typed through a helper rather than an `as TreeSlice` on the literal: the
  // literal alone infers `rootIds: never[]`, and the typed lint's `--fix`
  // strips the assertion it would otherwise need. Defined in here because the
  // hoisted factory runs before any module-level binding exists.
  const emptyTree = (): TreeSlice => ({
    rootIds: [],
    childrenByParent: {},
    nodeById: {},
  });
  return {
    emptyTree,
    tree: emptyTree(),
    reparentArtifact: vi.fn<(id: string, parentId: string | null) => boolean>(
      () => true,
    ),
    beginReparentMutation: vi.fn<
      (nodeId: string, parentId: string | null) => string | null
    >(() => "req-1"),
    request: vi.fn<(method: string, params: unknown) => Promise<unknown>>(),
    /**
     * Resolves rather than returning bare `null`: the commit chains `.catch`
     * directly off this call's return value.
     */
    enqueueWriteCommand: vi.fn<(intent: unknown) => unknown>(() =>
      Promise.resolve(null),
    ),
  };
});

const tab = {
  store: {
    getState: () => ({
      snapshotLoaded: true,
      artifactRecordMode: WHOLE_LIST_MODE,
      tree: seam.tree,
      reparentArtifact: seam.reparentArtifact,
      beginReparentMutation: seam.beginReparentMutation,
      enqueueWriteCommand: seam.enqueueWriteCommand,
      submitWriteCommand: forwardWriteSubmission(seam.enqueueWriteCommand),
    }),
  },
};

vi.mock("@/lib/registries/epic-session-registry", () => ({
  getOpenEpicRegistry: () => ({
    subscribe: (_listener: () => void) => () => undefined,
    nextByteEvictionGraceDeadlineMs: () => null,
    peek: () => tab,
  }),
  getEpicSessionHandleHostClient: () => ({ request: seam.request }),
  getEpicSessionHandleHostId: () => "host-1",
}));

vi.mock("@/lib/registries/epic-session-controller", () => ({
  getEpicSessionController: () => ({
    readTabSnapshot: () => ({ handle: tab, artifactIndexSession: null }),
  }),
}));

const { commitSidebarReparentDrop } =
  await import("@/components/epic-canvas/dnd/root-dnd-commits");

function node(
  id: string,
  type: TreeNode["type"],
  parentId: string | null,
): TreeNode {
  return {
    id,
    parentId,
    title: id,
    type,
    status: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

function treeOf(nodes: readonly TreeNode[]): TreeSlice {
  return {
    rootIds: nodes.filter((n) => n.parentId === null).map((n) => n.id),
    childrenByParent: {},
    nodeById: Object.fromEntries(nodes.map((n) => [n.id, n] as const)),
  };
}

function dropArtifact(): void {
  commitSidebarReparentDrop({
    epicId: "epic-1",
    sourceNodeId: "spec-1",
    newParentId: "spec-parent",
    panelId: "artifacts",
    viewTabId: "tab-1",
    binding: sidebarDragBinding({
      epicId: "epic-1",
      viewTabId: "tab-1",
      nodeId: "spec-1",
    }),
  });
}

beforeEach(() => {
  seam.tree = seam.emptyTree();
  seam.reparentArtifact.mockClear();
  seam.beginReparentMutation.mockClear();
  seam.request.mockClear();
  seam.enqueueWriteCommand.mockClear();
});

describe("commitSidebarReparentDrop", () => {
  it("enqueues an artifact drop as a write command, with no direct doc write", () => {
    seam.tree = treeOf([
      node("spec-1", "spec", null),
      node("spec-parent", "spec", null),
    ]);

    dropArtifact();

    expect(seam.enqueueWriteCommand).toHaveBeenCalledTimes(1);
    expect(seam.enqueueWriteCommand).toHaveBeenCalledWith({
      kind: "reparent-artifact",
      artifactId: "spec-1",
      parentId: "spec-parent",
    });
    // The queue is the only writer. A direct write beside it would apply the
    // move twice - once locally, once when the command commits.
    expect(seam.reparentArtifact).not.toHaveBeenCalled();
    expect(seam.request).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "a chat onto another chat",
      nodes: [node("chat-1", "chat", null), node("chat-2", "chat", null)],
      source: "chat-1",
      parent: "chat-2",
    },
    {
      name: "a nested chat to the top level",
      nodes: [node("chat-2", "chat", null), node("chat-1", "chat", "chat-2")],
      source: "chat-1",
      parent: null,
    },
  ])("commits nothing for $name", ({ nodes, source, parent }) => {
    seam.tree = treeOf(nodes);

    commitSidebarReparentDrop({
      epicId: "epic-1",
      sourceNodeId: source,
      newParentId: parent,
      panelId: "chats",
      viewTabId: "tab-1",
      binding: sidebarDragBinding({
        epicId: "epic-1",
        viewTabId: "tab-1",
        nodeId: source,
      }),
    });

    expect(seam.request).not.toHaveBeenCalled();
    expect(seam.beginReparentMutation).not.toHaveBeenCalled();
    expect(seam.reparentArtifact).not.toHaveBeenCalled();
    expect(seam.enqueueWriteCommand).not.toHaveBeenCalled();
  });
});

describe("commitSidebarReparentDrop never lets a queue failure escape as an unhandled rejection", () => {
  it("an artifact enqueue rejection is logged, a teardown answer is not, and neither is ever unhandled", async () => {
    seam.tree = treeOf([
      node("spec-1", "spec", null),
      node("spec-parent", "spec", null),
    ]);
    const capture = captureUnhandledRejections();
    const errorSpy = vi.spyOn(appLogger, "error").mockImplementation(() => {});

    try {
      // A generic worker/bridge fault: logged.
      seam.enqueueWriteCommand.mockRejectedValueOnce(
        new Error("worker bridge fault"),
      );
      dropArtifact();
      await drainRejections();
      expect(errorSpy).toHaveBeenCalledTimes(1);

      errorSpy.mockClear();

      // TEARDOWN is not a rejection on this path and so not a log:
      // `callOrNullOnTeardown` in the store maps `BridgeDisposedError` to a
      // `null` answer before it reaches here.
      seam.enqueueWriteCommand.mockResolvedValueOnce(null);
      dropArtifact();
      await drainRejections();
      expect(errorSpy).not.toHaveBeenCalled();

      expect(capture.seen).toEqual([]);
    } finally {
      capture.stop();
      errorSpy.mockRestore();
    }
  });
});

/**
 * Rejections are asserted through Node's own `process` event rather than a
 * DOM `unhandledrejection` listener: `vitest.config.ts` sets
 * `dangerouslyIgnoreUnhandledErrors` and the setup file registers a
 * process-level swallow, so an empty-array assertion taken off the DOM event
 * reads the same whether nothing rejected or nothing fired at all. Mirrors
 * `epic-title-write-settlement.test.ts`'s helpers of the same names.
 */
function captureUnhandledRejections(): {
  readonly seen: unknown[];
  readonly stop: () => void;
} {
  const seen: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    seen.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  return {
    seen,
    stop: () => {
      process.off("unhandledRejection", onUnhandled);
    },
  };
}

/** Two macrotasks: one for the `.catch` to run, one for Node to judge it. */
async function drainRejections(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}
