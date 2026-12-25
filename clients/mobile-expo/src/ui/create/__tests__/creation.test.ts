import { IDS } from "@traycer-clients/shared/host-transport/__tests__/chat-stream-client-test-support";
import { createChatRequestSchemaV16 } from "@traycer/protocol/host/epic/unary-schemas";
import { expect, it } from "vitest";
import { addChat, CreateRefused } from "../creation";
import { fakeRemote } from "./fake-remote";

it.each([
  { rows: [], workspaceMode: "folderless" },
  { rows: [{}], workspaceMode: "inherit" },
])(
  "adds a bot as $workspaceMode from what the task has bound",
  async ({ rows, workspaceMode }) => {
    const { remote, sendUnary } = fakeRemote(7);
    sendUnary
      .mockResolvedValueOnce({ rows })
      .mockResolvedValueOnce({ chatId: IDS.chatId });
    const bot = await addChat(remote, IDS.epicId, null, IDS.chatId);
    expect(bot).toMatchObject({
      id: IDS.chatId,
      kind: "bot",
      title: "New bot",
      parentId: null,
    });
    expect(sendUnary.mock.calls.map(([method]) => method)).toEqual([
      "worktree.listBindingsForEpic",
      "epic.createChat",
    ]);
    expect(
      createChatRequestSchemaV16.parse(sendUnary.mock.calls[1][1]),
    ).toEqual({
      ...IDS,
      hostId: remote.hostId,
      title: "",
      parentId: null,
      workspaceMode,
    });
  },
);

it("adds a worker under its parent without reading the task's folders", async () => {
  const { remote, sendUnary } = fakeRemote(7);
  sendUnary.mockResolvedValueOnce({ chatId: IDS.chatId });
  const worker = await addChat(remote, IDS.epicId, "parent", IDS.chatId);
  expect(worker).toMatchObject({
    kind: "worker",
    title: "Untitled worker",
    parentId: "parent",
  });
  expect(sendUnary.mock.calls.map(([method]) => method)).toEqual([
    "epic.createChat",
  ]);
  expect(
    createChatRequestSchemaV16.parse(sendUnary.mock.calls[0][1]),
  ).toMatchObject({ parentId: "parent", workspaceMode: "inherit" });
});

it("throws the computer's refusal", async () => {
  const { remote, sendUnary } = fakeRemote(7);
  sendUnary.mockResolvedValueOnce({
    refusal: { message: "Unavailable.", remedy: "Try later." },
  });
  await expect(
    addChat(remote, IDS.epicId, "parent", IDS.chatId),
  ).rejects.toThrow(new CreateRefused("Unavailable. Try later."));
});

it("does not open a chat other than the one it asked for", async () => {
  const { remote, sendUnary } = fakeRemote(7);
  sendUnary.mockResolvedValueOnce({ chatId: "another-chat" });
  await expect(
    addChat(remote, IDS.epicId, "parent", IDS.chatId),
  ).rejects.toThrow("Unexpected chat");
});

it("makes the sample's bot locally", async () => {
  await expect(
    addChat(null, IDS.epicId, null, IDS.chatId),
  ).resolves.toMatchObject({ id: IDS.chatId, kind: "bot" });
});
