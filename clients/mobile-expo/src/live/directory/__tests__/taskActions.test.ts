import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { expect, it, vi } from "vitest";
import type { ComputerClient } from "../../../client";
import type { Answer, Remote } from "../rpc";
import {
  deleteTasks,
  readDeleteWorktrees,
  renameTask,
  setTaskPinned,
  TaskWriteError,
} from "../taskActions";
import { beginTaskEdit, taskEditsSince } from "../task-edits";

type Entry = Answer<"worktree.listAllForHost">["worktrees"][number];

function connection() {
  const controller = new AbortController();
  const sendUnary = vi.fn();
  const streamClient = new FakeStreamClient(true);
  const remote: Remote = {
    session: { sendUnary },
    streamClient,
    hostId: "host",
    userId: "user",
    signal: controller.signal,
    unaryVersion: () => null,
    connection: {
      get: () => ({ state: "connected", since: 0, refusal: null }),
      subscribe: () => () => undefined,
      retry: () => undefined,
    },
  };
  const computer: ComputerClient = {
    account: null,
    pool: () => null,
    copies: () => null,
    name: "Computer",
    remote,
    tasks: () => Promise.resolve([]),
    chats: () => Promise.resolve([]),
    open: () => {
      throw new Error("No chat is opened here.");
    },
    dispose: () => undefined,
  };
  const shown = () =>
    Object.fromEntries(taskEditsSince(remote, Date.now() + 1));
  const pending = () => Object.fromEntries(taskEditsSince(remote, 0));
  return { computer, remote, sendUnary, streamClient, shown, pending };
}

function candidate(worktreePath: string, ownerEpicIds: string[]) {
  return {
    worktreePath,
    repoLabel: "app",
    branch: "work",
    uncommittedCount: 0,
    branchStatus: null,
    ownerEpicIds,
    provenRemovable: true,
  };
}

function entry(worktreePath: string, overrides: Partial<Entry>): Entry {
  return {
    worktreePath,
    repoLabel: "app",
    repoIdentifier: null,
    branch: "work",
    inUse: false,
    uncommittedCount: 0,
    gitRemovable: true,
    scripts: null,
    lastActivityAt: null,
    owners: [{ epicId: "a", ownerKind: "chat", ownerId: "c", updatedAt: 1 }],
    branchStatus: null,
    createdAt: null,
    prState: null,
    prNumber: null,
    prUrl: null,
    mergedHeadShaMatches: false,
    submodules: [],
    atBaseCommit: true,
    resolvedAt: 1,
    presence: "present",
    gitUnreadable: false,
    ...overrides,
  };
}

it("removes a worktree only when every task that owns it was deleted", async () => {
  const { computer, sendUnary, streamClient, shown } = connection();
  sendUnary.mockResolvedValueOnce({
    results: [
      { taskId: "a", success: true },
      { taskId: "b", success: false, errorMessage: "Still running." },
    ],
  });
  const result = await deleteTasks(
    computer,
    ["a", "b", "c"],
    [
      candidate("/w/a", ["a"]),
      candidate("/w/shared", ["a", "b"]),
      candidate("/w/b", ["b"]),
      candidate("/w/unasked", ["a", "elsewhere"]),
      candidate("/w/c", ["c"]),
    ],
  );
  expect(result.deleted).toEqual(["a"]);
  expect(result.failed).toEqual([
    { epicId: "b", message: "Still running." },
    { epicId: "c", message: "The computer didn’t say why." },
  ]);
  expect(shown()).toEqual({ a: { deleted: true } });
  expect(streamClient.subscribes).toMatchObject([
    {
      method: "worktree.deleteBatchByPath",
      params: { targets: [{ worktreePath: "/w/a", stopOwners: false }] },
    },
  ]);
  streamClient.sessions[0].emitStatus("closed");
  await expect(result.worktrees).resolves.toMatchObject({
    uncertain: ["/w/a"],
  });
});

it("removes no worktree and restores the tasks when the delete call fails", async () => {
  const { computer, sendUnary, streamClient, pending } = connection();
  sendUnary.mockRejectedValueOnce(new Error("offline"));
  await expect(
    deleteTasks(computer, ["a", "b"], [candidate("/w/a", ["a"])]),
  ).rejects.toBeInstanceOf(TaskWriteError);
  expect(pending()).toEqual({});
  expect(streamClient.subscribes).toEqual([]);
});

it("collects only unused worktrees these tasks alone own, across every page", async () => {
  const { computer, sendUnary } = connection();
  const owner = (epicId: string): Entry["owners"][number] => ({
    epicId,
    ownerKind: "chat",
    ownerId: "c",
    updatedAt: 1,
  });
  sendUnary
    .mockResolvedValueOnce({
      worktrees: [
        entry("/w/a", {}),
        entry("/w/in-use", { inUse: true }),
        entry("/w/unresolved", { resolvedAt: null }),
        entry("/w/unowned", { owners: [] }),
        entry("/w/shared", { owners: [owner("a"), owner("z")] }),
      ],
      nextCursor: "1",
    })
    .mockResolvedValueOnce({
      worktrees: [entry("/w/b", { owners: [owner("a"), owner("b")] })],
      nextCursor: null,
    });
  const found = await readDeleteWorktrees(computer, ["a", "b"], null);
  expect(found.map((item) => [item.worktreePath, item.ownerEpicIds])).toEqual([
    ["/w/a", ["a"]],
    ["/w/b", ["a", "b"]],
  ]);
  expect(sendUnary.mock.calls[1][1]).toMatchObject({ cursor: "1" });
});

it("fails instead of returning a short list when a page cursor repeats", async () => {
  const { computer, sendUnary } = connection();
  sendUnary.mockResolvedValue({
    worktrees: [entry("/w/a", {})],
    nextCursor: "again",
  });
  await expect(readDeleteWorktrees(computer, ["a"], null)).rejects.toThrow(
    "Couldn’t read this computer’s worktrees.",
  );
  expect(sendUnary).toHaveBeenCalledTimes(2);
});

it.each([
  [
    "rename",
    (computer: ComputerClient) => renameTask(computer, "a", "New"),
    { title: "New" },
    { title: "Old" },
  ],
  [
    "pin",
    (computer: ComputerClient) => setTaskPinned(computer, "a", true),
    { pinned: true },
    { pinned: false },
  ],
])(
  "shows a %s at once and puts the old value back when refused",
  async (_, write, next, old) => {
    const { computer, remote, sendUnary, pending } = connection();
    beginTaskEdit(remote, "a", old).accept();
    const answer = Promise.withResolvers<never>();
    sendUnary.mockReturnValueOnce(answer.promise);
    const written = write(computer);
    expect(pending()).toEqual({ a: next });
    answer.reject(new Error("refused"));
    await expect(written).rejects.toBeInstanceOf(TaskWriteError);
    expect(pending()).toEqual({ a: old });
  },
);

it("sends the second press after the first, even when the first fails", async () => {
  const { computer, sendUnary, pending } = connection();
  const first = Promise.withResolvers<never>();
  sendUnary.mockReturnValueOnce(first.promise).mockResolvedValueOnce({});
  const one = renameTask(computer, "a", "One");
  const two = renameTask(computer, "a", "Two");
  const refused = expect(one).rejects.toBeInstanceOf(TaskWriteError);
  await vi.waitFor(() => expect(sendUnary).toHaveBeenCalledTimes(1));
  first.reject(new Error("refused"));
  await refused;
  await two;
  expect(sendUnary).toHaveBeenCalledTimes(2);
  expect(pending()).toEqual({ a: { title: "Two" } });
});
