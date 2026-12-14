import { assert, expect, it, vi } from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  IDS,
  snapshotEnvelope,
} from "@traycer-clients/shared/host-transport/__tests__/chat-stream-client-test-support";
import {
  chatSubscribeClientFrameSchema,
  chatRunSettingsSchema,
  openChatWindowedSnapshotSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  createChatRequestSchemaV16,
  createEpicRequestSchemaV15,
} from "@traycer/protocol/host/epic/unary-schemas";
import { addChat, startTask, type Remote } from "../creation";
import {
  catalog,
  initialSettings,
  providerTabs,
  selectModel,
} from "../catalog";
import { prepare } from "../folders";

function fixture() {
  const sendUnary = vi.fn();
  const streamClient = new FakeStreamClient(true);
  const remote: Remote = {
    session: { sendUnary },
    streamClient,
    hostId: "host-1",
    userId: "user-1",
    signal: new AbortController().signal,
  };
  return { remote, sendUnary, streamClient };
}

const settings = chatRunSettingsSchema.parse({
  harnessId: "codex",
  model: "test-model",
  agentMode: "regular",
  reasoningEffort: null,
  permissionMode: "auto",
});

it("creates a task and first bot in one call, keeping the personal mobile send and worktree on the selected host", async () => {
  const { remote, sendUnary, streamClient } = fixture();
  const workspacePath = "/project";
  const repoIdentifier = { owner: "sample", repo: "project" };
  sendUnary
    .mockResolvedValueOnce({
      folders: [{ workspacePath, workspaceName: "project", repoIdentifier }],
    })
    .mockResolvedValueOnce({
      workspaces: [
        {
          workspacePath,
          resolvedAt: 1,
          presence: "present",
          isGitRepo: true,
          repoBranchPrefix: { status: "absent" },
          worktrees: [{ isMain: true, branch: "main", head: "abc" }],
        },
      ],
    })
    .mockResolvedValueOnce({ initialTurnStarted: true });
  const folder = await prepare(remote, workspacePath);
  const result = await startTask(remote, "task", "First\nSecond", settings, [
    folder.intent,
  ]);
  expect(sendUnary.mock.calls.map(([method]) => method)).toEqual([
    "workspace.prepareFolders",
    "worktree.listByWorkspacePaths",
    "epic.create",
  ]);
  expect(
    createEpicRequestSchemaV15.parse(sendUnary.mock.calls[2][1]),
  ).toMatchObject({
    epic: { id: result.task.id, title: "", initialUserPrompt: "First\nSecond" },
    repoIdentifiers: [repoIdentifier],
    workspaces: [{ workspacePath }],
    owner: null,
    chat: {
      chatId: result.chat.id,
      hostId: remote.hostId,
      workspaceMode: "inherit",
      worktreeIntent: {
        entries: [
          { kind: "worktree", isPrimary: true, branch: { source: "main" } },
        ],
      },
      initialMessage: {
        sender: { userId: remote.userId },
        sentFromHostId: null,
        settings,
        content: {
          content: [
            { content: [{ text: "First" }] },
            { content: [{ text: "Second" }] },
          ],
        },
      },
    },
  });
  expect(result.initialMessage).toBe("");
  expect(streamClient.sessions).toHaveLength(0);
});

it("reuses both ids when a detached turn needs a stream send and waits for the matching acknowledgement", async () => {
  const { remote, sendUnary, streamClient } = fixture();
  sendUnary.mockResolvedValueOnce({ initialTurnStarted: false });
  const pending = startTask(remote, "task", "Test", settings, []);
  await vi.waitFor(() => expect(streamClient.sessions).toHaveLength(1));
  const stream = streamClient.sessions[0];
  stream.negotiatedSchemaVersion =
    streamClient.subscribesAtVersion[0].schemaVersion;
  const request = createEpicRequestSchemaV15.parse(sendUnary.mock.calls[0][1]);
  const chat = request.chat;
  assert(chat?.initialMessage);
  const address = {
    epicId: request.epic.id,
    chatId: chat.chatId,
    hasBinaryPayload: false,
  };
  const base = snapshotEnvelope([], []);
  const snapshot = openChatWindowedSnapshotSchema.parse(base.snapshot);
  const envelope = {
    ...base,
    ...address,
    snapshot: { ...snapshot, chat: { ...snapshot.chat, id: chat.chatId } },
  };
  stream.emit(envelope, null);
  stream.emit(envelope, null);
  expect(stream.sentFrames).toHaveLength(1);
  expect(
    chatSubscribeClientFrameSchema.parse(stream.sentFrames[0]),
  ).toMatchObject({
    ...address,
    kind: "send",
    clientActionId: chat.initialMessage.clientActionId,
    messageId: chat.initialMessage.messageId,
    settings,
  });
  stream.emit(
    {
      ...address,
      kind: "actionAck",
      action: "send",
      status: "accepted",
      clientActionId: chat.initialMessage.clientActionId,
      reason: null,
      code: null,
    },
    null,
  );
  await expect(pending).resolves.toMatchObject({
    deliveryUnconfirmed: false,
    initialMessage: "",
  });
  expect(stream.closed).toBe(true);
});

it("reports a failed factory conversion as the existing task and never creates another one", async () => {
  const { remote, sendUnary } = fixture();
  sendUnary
    .mockResolvedValueOnce({ initialTurnStarted: true })
    .mockRejectedValueOnce(new Error("forbidden"));
  const result = await startTask(
    remote,
    "factory",
    "Ship the weekly release",
    settings,
    [],
  );
  expect(result).toMatchObject({
    factoryPending: true,
    task: { kind: "task", title: "Weekly release Factory" },
    chat: { title: "Release" },
  });
  expect(
    sendUnary.mock.calls.map(([method, params]) => [method, params.epicId]),
  ).toEqual([
    ["epic.create", undefined],
    ["epic.setTaskKind", result.task.id],
  ]);
});

it("never opens refused chats or promotes a refused task", async () => {
  const { remote, sendUnary } = fixture();
  sendUnary.mockResolvedValue({
    refusal: { message: "Unavailable.", remedy: "Try later." },
  });
  await expect(
    startTask(remote, "factory", "Job", settings, []),
  ).rejects.toThrow("Unavailable. Try later.");
  await expect(
    addChat(remote, IDS.epicId, "parent", IDS.chatId),
  ).rejects.toThrow("Unavailable.");
  expect(sendUnary.mock.calls.map(([method]) => method)).toEqual([
    "epic.create",
    "epic.createChat",
  ]);
  expect(
    createChatRequestSchemaV16.parse(sendUnary.mock.calls[1][1]),
  ).toMatchObject({ ...IDS, parentId: "parent" });
});

it("adds a top-level bot without running a turn in a task with no folders", async () => {
  const { remote, sendUnary } = fixture();
  sendUnary
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ chatId: IDS.chatId });
  const bot = await addChat(remote, IDS.epicId, null, IDS.chatId);
  expect(bot.kind).toBe("bot");
  expect(createChatRequestSchemaV16.parse(sendUnary.mock.calls[1][1])).toEqual({
    ...IDS,
    hostId: remote.hostId,
    title: "",
    parentId: null,
    workspaceMode: "folderless",
  });
});

it("keeps sample messages local and requires an explicit choice for a full-access-only provider", async () => {
  const sample = await startTask(null, "task", "Example", settings, []);
  expect(sample.initialMessage).toBe("Example");
  const { remote, sendUnary } = fixture();
  sendUnary
    .mockResolvedValueOnce({
      harnesses: [
        {
          id: "codex",
          label: "Codex",
          enabled: true,
          available: true,
          modes: ["gui"],
          supportedPermissionModes: ["full_access"],
        },
      ],
    })
    .mockResolvedValueOnce({ models: [{ harnessId: "codex", slug: "model" }] });
  const providers = await catalog(remote, null, null);
  expect(providers[0].models).toHaveLength(1);
  expect(initialSettings(providers)).toBeNull();
});

it("opens the selected provider, browses without changing the model and finds matches in other tabs", async () => {
  const providers = await catalog(null, null, null);
  const chosen = selectModel(
    providers[1],
    providers[1].models[1],
    "auto",
    null,
  );
  const open = providerTabs(providers, "", null, chosen.harnessId);
  expect(open.active?.id).toBe("claude");
  const browsing = providerTabs(providers, "", "codex", chosen.harnessId);
  expect(browsing.active?.id).toBe("codex");
  const search = providerTabs(
    providers,
    "  soNNeT ",
    "codex",
    chosen.harnessId,
  );
  expect(search.tabs.map((p) => p.label)).toEqual(["Claude Code"]);
  expect(search.active?.models.map((m) => m.label)).toEqual(["Sonnet 4.6"]);
  expect(chosen.model).toBe("opus-4.6");
  expect(
    providerTabs(providers, "xyz", "codex", chosen.harnessId).active,
  ).toBeUndefined();
});
