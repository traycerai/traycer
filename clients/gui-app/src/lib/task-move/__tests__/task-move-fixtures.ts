import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import type { MoveInputs } from "../task-move-overview";
import type { TaskMoveSurroundings } from "../task-move-progress";

export const MOVE_ID = "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f";

/** A person's own task moving to a team, being prepared. */
export function baseMove(overrides: Partial<TaskMove>): TaskMove {
  return {
    moveId: MOVE_ID,
    from: { kind: "personal", userId: "user-me" },
    to: { kind: "team", environmentId: "env-acme" },
    targetHostId: "host-box",
    state: "preparing",
    endReason: null,
    chats: [],
    folders: [],
    requestedByUserId: null,
    expiresAt: null,
    pausedThreads: [],
    ...overrides,
  };
}

export function surroundingsOf(
  overrides: Partial<TaskMoveSurroundings>,
): TaskMoveSurroundings {
  return {
    toName: "Acme",
    agentTitles: new Map([["chat-1", "Find the p99 regression"]]),
    agentHosts: new Map([["chat-1", "host-laptop"]]),
    busyChatIds: new Set(),
    hostLabels: new Map([["host-box", "build-box-01"]]),
    names: new Map(),
    viewer: { userId: "user-me", adminOfEnvironmentIds: new Set() },
    bringUnpushedWork: null,
    ...overrides,
  };
}

export const LAPTOP = "host-laptop";
export const MINI = "host-mini";

export const INPUTS: MoveInputs = {
  direction: "personal-to-team",
  teamName: "Acme Platform",
  environmentId: "env-acme",
  chats: [
    {
      chatId: "c-api",
      title: "Find the p99 regression",
      hostId: LAPTOP,
      ownerUserId: "user-me",
      isPrivate: false,
      providerId: null,
      parentChatId: null,
    },
    {
      chatId: "c-notes",
      title: "Write the summary",
      hostId: LAPTOP,
      ownerUserId: "user-me",
      isPrivate: false,
      providerId: null,
      parentChatId: null,
    },
    {
      chatId: "c-pool",
      title: "Compare pool sizes",
      hostId: MINI,
      ownerUserId: "user-me",
      isPrivate: false,
      providerId: null,
      parentChatId: null,
    },
    {
      chatId: "c-scratch",
      title: "Flame graph scratch",
      hostId: LAPTOP,
      ownerUserId: "user-me",
      isPrivate: true,
      providerId: null,
      parentChatId: null,
    },
  ],
  sources: [
    {
      hostId: LAPTOP,
      label: "MacBook Pro",
      state: "ok",
      facts: {
        chats: [
          { chatId: "c-api", folderPaths: ["/code/checkout-api"] },
          {
            chatId: "c-notes",
            folderPaths: ["/code/latency-notes"],
          },
          {
            chatId: "c-scratch",
            folderPaths: ["/code/checkout-api"],
          },
        ],
        folders: [
          {
            folderPath: "/code/checkout-api",
            workspacePath: "/code/checkout-api",
            repo: { owner: "acme", repo: "checkout-api" },
            branch: "fix/p99",
            unpushedCommits: 3,
            editedFiles: 4,
            newFiles: 2,
            limits: [],
          },
          {
            folderPath: "/code/latency-notes",
            workspacePath: "/code/latency-notes",
            repo: null,
            branch: null,
            unpushedCommits: 0,
            editedFiles: 0,
            newFiles: 0,
            limits: [],
          },
        ],
      },
    },
    { hostId: MINI, label: "Mac mini", state: "off" },
  ],
  targets: [
    {
      hostId: "host-box",
      label: "build-box-01",
      sandbox: false,
      clonePaths: new Map([["acme/checkout-api", "/srv/code/checkout-api"]]),
      providerIds: null,
      outdated: false,
    },
  ],
  viewerUserId: "user-recipient",
  notInPersonal: [],
  preview: {
    refusals: [],
    losesAccess: [{ kind: "person", userId: "user-priya" }, { kind: "link" }],
    blockingChats: [],
    stayingChats: 1,
    attachmentBytes: 0,
    repos: [{ repo: { owner: "acme", repo: "checkout-api" }, covered: true }],
    foldersNotBrought: [],
    reposNeededOnTarget: [],
  },
  names: new Map([["user-priya", "priya@contoso.com"]]),
};
