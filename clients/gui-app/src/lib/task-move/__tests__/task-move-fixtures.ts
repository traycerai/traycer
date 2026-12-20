import type { MoveInputs } from "../task-move-overview";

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
          { chatId: "c-api", busy: false, folderPaths: ["/code/checkout-api"] },
          {
            chatId: "c-notes",
            busy: false,
            folderPaths: ["/code/latency-notes"],
          },
          {
            chatId: "c-scratch",
            busy: false,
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
  teamHostIds: new Set(["host-box"]),
  notInPersonal: [],
  preview: {
    refusals: [],
    losesAccess: [{ kind: "person", userId: "user-priya" }, { kind: "link" }],
    blockingChats: [],
    stayingChats: 1,
    attachmentBytes: 0,
    repos: [{ repo: { owner: "acme", repo: "checkout-api" }, covered: true }],
  },
  names: new Map([["user-priya", "priya@contoso.com"]]),
};
