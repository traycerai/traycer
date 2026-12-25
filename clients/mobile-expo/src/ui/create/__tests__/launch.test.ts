import "../../../live/__tests__/browser-globals";
import {
  IDS,
  snapshotEnvelope,
} from "@traycer-clients/shared/host-transport/__tests__/chat-stream-client-test-support";
import {
  chatRunSettingsSchema,
  chatSubscribeClientFrameSchema,
  openChatWindowedSnapshotSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  createEpicRequestSchemaV15,
  epicCreateIntentStepSchema,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  HostRpcError,
  markTargetAnswer,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { TEAM_CREATE_HOST_TOO_OLD } from "@/lib/epic-create-admission";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLocalStoreRepairStore } from "@/stores/local-store/local-store-repair-store";
import { CreateRefused, refusalToast, type Remote } from "../creation";
import { prepareLaunch, sendLaunch } from "../launch";
import { fakeRemote, noFolders } from "./fake-remote";

// The phone holds no copy of any picture, so its bytes come from the computer.
vi.mock("expo-sqlite", () => ({}));
vi.mock("../../chat/images", () => ({ chatPictureFile: () => null }));
vi.mock("expo-file-system", () => ({
  Paths: { document: "" },
  Directory: class {},
  File: class {
    readonly exists = false;
  },
}));

const settings = chatRunSettingsSchema.parse({
  harnessId: "codex",
  model: "test-model",
  agentMode: "regular",
  reasoningEffort: null,
  permissionMode: "auto",
});

const text = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
};

const picture = {
  type: "doc",
  content: [
    {
      type: "imageAttachment",
      attrs: {
        id: "image-1",
        fileName: "picture.png",
        mimeType: "image/png",
        hash: "a".repeat(64),
      },
    },
  ],
};

beforeEach(() => {
  useAuthStore.setState({ shareableTeams: [] });
});

function prepare(remote: Remote, content: typeof text | typeof picture) {
  return prepareLaunch({
    remote,
    draftId: "draft-1",
    workspace: noFolders,
    ids: null,
    teamId: null,
    content,
    typed: content,
    settings,
    remembered: settings,
  });
}

function sentRequest(params: unknown) {
  const request = createEpicRequestSchemaV15.parse(params);
  const chat = request.chat;
  assert(chat?.initialMessage);
  return { epic: request.epic, chat, message: chat.initialMessage };
}

describe("sendLaunch", () => {
  it("sends the same task, chat and message ids again", async () => {
    const { remote, sendUnary } = fakeRemote(7);
    sendUnary
      .mockRejectedValueOnce(new Error("lost"))
      .mockResolvedValueOnce({});
    const launch = prepare(remote, text);
    await expect(sendLaunch(remote, launch, false)).resolves.toMatchObject({
      kind: "pending",
    });
    await expect(sendLaunch(remote, launch, true)).resolves.toEqual({
      kind: "landed",
    });
    const [first, second] = sendUnary.mock.calls;
    const sent = sentRequest(first[1]);
    expect(sentRequest(second[1])).toEqual(sent);
    expect(sent.epic.id).toBe(launch.task.id);
    expect(sent.chat.chatId).toBe(launch.chat.id);
    expect(sent.message.messageId).toBe(launch.opening.messageId);
    // The idempotency key and the replay flag.
    expect([first[2], first[6]]).toEqual([launch.task.id, false]);
    expect([second[2], second[6]]).toEqual([launch.task.id, true]);
  });

  it("throws CreateRefused when the computer answers no", async () => {
    const { remote, sendUnary } = fakeRemote(7);
    const error = new HostRpcError({
      code: "RPC_ERROR",
      message: "Not allowed.",
      requestId: "request-1",
      method: "epic.create",
      fatalDetails: null,
    });
    markTargetAnswer(error);
    sendUnary.mockRejectedValueOnce(error);
    await expect(
      sendLaunch(remote, prepare(remote, text), false),
    ).rejects.toThrow(new CreateRefused("Couldn't create task. Not allowed."));
  });

  it("offers to repair the computer that refused for its local store", async () => {
    const { remote, sendUnary } = fakeRemote(7);
    const refusal = {
      kind: "local-store-unavailable",
      message: "Unavailable.",
      remedy: "Try later.",
    };
    sendUnary.mockResolvedValueOnce({ refusal });
    const error: unknown = await sendLaunch(
      remote,
      prepare(remote, text),
      false,
    ).catch((thrown: unknown) => thrown);
    const notice = refusalToast(error);
    expect(notice.message).toBe("Unavailable. Try later.");
    notice.action?.onPress();
    expect(useLocalStoreRepairStore.getState().pending).toEqual({
      hostId: remote.hostId,
      refusal,
    });
  });

  it.each([
    {
      name: "stopped",
      step: {
        kind: "stopped",
        chatKind: "bot",
        reason: "user-stopped",
        message: "Stopped.",
        draftRecovery: null,
      },
    },
    {
      name: "a refused opening",
      step: {
        kind: "refused",
        chatKind: "bot",
        code: "PERMISSION_DENIED",
        reason: "Denied.",
        draftRecovery: null,
      },
    },
    {
      name: "failed preparation",
      step: {
        kind: "preparation-failed",
        chatKind: "bot",
        code: "MESSAGE_START_FAILED",
        reason: "Failed.",
        draftRecovery: null,
      },
    },
    {
      name: "awaiting sign-in after the chat",
      step: { kind: "awaiting-sign-in", chatKind: "bot" },
    },
  ])("lands a task whose step is $name", async ({ step }) => {
    const { remote, sendUnary } = fakeRemote(7);
    sendUnary.mockResolvedValueOnce({
      intent: { step: epicCreateIntentStepSchema.parse(step) },
    });
    await expect(
      sendLaunch(remote, prepare(remote, text), false),
    ).resolves.toEqual({ kind: "landed" });
  });

  it.each([
    {
      step: { kind: "creating-task", backend: "records", retry: null },
      message: "Couldn’t finish creating the task yet. Retry to continue.",
    },
    {
      step: {
        kind: "creating-task",
        backend: "records",
        retry: { reason: "transport", message: "No connection." },
      },
      message: "No connection.",
    },
    {
      step: { kind: "awaiting-sign-in", chatKind: null },
      message:
        "Sign back in with the original account to finish creating this task.",
    },
  ])("holds a task before its chat: $message", async ({ step, message }) => {
    const { remote, sendUnary } = fakeRemote(7);
    sendUnary.mockResolvedValueOnce({
      intent: { step: epicCreateIntentStepSchema.parse(step) },
    });
    await expect(
      sendLaunch(remote, prepare(remote, text), false),
    ).resolves.toEqual({ kind: "pending", message });
  });

  it.each([
    {
      step: {
        kind: "task-refused",
        code: "denied",
        message: "Denied.",
        remedy: "Ask an owner.",
        reportable: false,
        draftRecovery: null,
      },
      message: "Denied. Ask an owner.",
    },
    {
      step: {
        kind: "task-refused",
        code: "denied",
        message: "Denied.",
        remedy: null,
        reportable: false,
        draftRecovery: null,
      },
      message: "Denied.",
    },
    {
      step: {
        kind: "abandoned",
        reason: "create-failed",
        message: "Gave up.",
        draftRecovery: null,
      },
      message: "Gave up.",
    },
  ])("refuses a task that was not made: $message", async (row) => {
    const { remote, sendUnary } = fakeRemote(7);
    sendUnary.mockResolvedValueOnce({
      intent: { step: epicCreateIntentStepSchema.parse(row.step) },
    });
    await expect(
      sendLaunch(remote, prepare(remote, text), false),
    ).rejects.toThrow(new CreateRefused(row.message));
  });

  it("creates the task an agent was already started for", () => {
    const { request } = prepareLaunch({
      remote: fakeRemote(7).remote,
      draftId: "draft-1",
      workspace: noFolders,
      ids: { epicId: "early-task", chatId: "early-chat" },
      teamId: null,
      content: text,
      typed: text,
      settings,
      remembered: settings,
    });
    expect([request.epic.id, request.chat?.chatId]).toEqual([
      "early-task",
      "early-chat",
    ]);
  });

  it("gives the message back when the bytes the computer lacks are gone", async () => {
    const { remote, sendUnary } = fakeRemote(7);
    sendUnary
      .mockResolvedValueOnce({
        refusal: {
          kind: "missing-attachment-bytes",
          message: "Missing.",
          remedy: "Send again.",
        },
      })
      .mockRejectedValueOnce(new Error("Gone"));
    await expect(
      sendLaunch(remote, prepare(remote, picture), false),
    ).rejects.toThrow(CreateRefused);
    expect(sendUnary.mock.calls.map(([method]) => method)).toEqual([
      "epic.create",
      "drafts.readBlob",
    ]);
  });

  it("sends once more with the image bytes when the computer lacks them", async () => {
    const { remote, sendUnary } = fakeRemote(7);
    const refusal = {
      kind: "missing-attachment-bytes",
      message: "Missing.",
      remedy: "Send again.",
    };
    sendUnary
      .mockResolvedValueOnce({ refusal })
      .mockResolvedValueOnce({ ok: true, bytesBase64: "aGVsbG8=" })
      .mockResolvedValueOnce({});
    const launch = prepare(remote, picture);
    await expect(sendLaunch(remote, launch, false)).resolves.toEqual({
      kind: "landed",
    });
    expect(sendUnary.mock.calls.map(([method]) => method)).toEqual([
      "epic.create",
      "drafts.readBlob",
      "epic.create",
    ]);
    const before = sentRequest(sendUnary.mock.calls[0][1]);
    const after = sentRequest(sendUnary.mock.calls[2][1]);
    expect(before.message.attachmentsByHash).toBe(true);
    expect(after.message.attachmentsByHash).toBeUndefined();
    expect(after.message.content.content?.[0].attrs).toEqual({
      id: "image-1",
      fileName: "picture.png",
      mimeType: "image/png",
      b64content: "aGVsbG8=",
    });
    expect([after.epic.id, after.chat.chatId, after.message.messageId]).toEqual(
      [before.epic.id, before.chat.chatId, before.message.messageId],
    );
    expect(sendUnary.mock.calls[2][6]).toBe(true);
  });

  it("delivers the first message itself for a computer below 1.7", async () => {
    const { remote, sendUnary, streamClient } = fakeRemote(6);
    sendUnary.mockResolvedValueOnce({ initialTurnStarted: false });
    const launch = prepare(remote, text);
    const answer = sendLaunch(remote, launch, false);
    await vi.waitFor(() => expect(streamClient.sessions).toHaveLength(1));
    const stream = streamClient.sessions[0];
    stream.negotiatedSchemaVersion =
      streamClient.subscribesAtVersion[0].schemaVersion;
    const address = {
      epicId: launch.task.id,
      chatId: launch.chat.id,
      hasBinaryPayload: false,
    };
    const base = snapshotEnvelope([], []);
    const snapshot = openChatWindowedSnapshotSchema.parse(base.snapshot);
    stream.emit(
      {
        ...base,
        ...address,
        snapshot: {
          ...snapshot,
          chat: {
            ...snapshot.chat,
            id: launch.chat.id,
            hostId: remote.hostId,
            userId: remote.userId,
          },
          access: { ...snapshot.access, ownerUserId: remote.userId },
        },
      },
      null,
    );
    expect(
      chatSubscribeClientFrameSchema.parse(stream.sentFrames[0]),
    ).toMatchObject({
      ...address,
      kind: "send",
      clientActionId: launch.opening.clientActionId,
      messageId: launch.opening.messageId,
    });
    stream.emit(
      {
        ...IDS,
        ...address,
        kind: "actionAck",
        action: "send",
        status: "accepted",
        clientActionId: launch.opening.clientActionId,
        reason: null,
        code: null,
      },
      null,
    );
    await expect(answer).resolves.toEqual({ kind: "landed" });
    expect(stream.closed).toBe(true);
  });
});

describe("prepareLaunch", () => {
  it("refuses a team's old computer before anything is sent", () => {
    useAuthStore.setState({
      shareableTeams: [{ teamId: "team-1", slug: "team", avatarUrl: null }],
    });
    const { remote, sendUnary } = fakeRemote(2);
    expect(() =>
      prepareLaunch({
        remote,
        draftId: "draft-1",
        workspace: noFolders,
        ids: null,
        teamId: "team-1",
        content: text,
        typed: text,
        settings,
        remembered: settings,
      }),
    ).toThrow(new CreateRefused(TEAM_CREATE_HOST_TOO_OLD));
    expect(sendUnary).not.toHaveBeenCalled();
  });
});
