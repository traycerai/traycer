import { describe, expect, it } from "vitest";
import {
  buildMoveOverview,
  folderKeyOf,
  INITIAL_MOVE_CHOICES,
  type MoveInputs,
} from "../task-move-overview";

const LAPTOP = "host-laptop";
const MINI = "host-mini";

const INPUTS: MoveInputs = {
  teamName: "Acme Platform",
  environmentId: "env-acme",
  chats: [
    {
      chatId: "c-api",
      title: "Find the p99 regression",
      hostId: LAPTOP,
      isPrivate: false,
      providerId: null,
    },
    {
      chatId: "c-notes",
      title: "Write the summary",
      hostId: LAPTOP,
      isPrivate: false,
      providerId: null,
    },
    {
      chatId: "c-pool",
      title: "Compare pool sizes",
      hostId: MINI,
      isPrivate: false,
      providerId: null,
    },
    {
      chatId: "c-scratch",
      title: "Flame graph scratch",
      hostId: LAPTOP,
      isPrivate: true,
      providerId: null,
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
            repo: { owner: "acme", repo: "checkout-api" },
            branch: "fix/p99",
            unpushedCommits: 3,
            editedFiles: 4,
            newFiles: 2,
            limits: [],
          },
          {
            folderPath: "/code/latency-notes",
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
    },
  ],
  teamHostIds: new Set(["host-box"]),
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

describe("buildMoveOverview", () => {
  it("holds the plan until every choice is answered, then sends exactly those answers", () => {
    const asked = buildMoveOverview(INPUTS, INITIAL_MOVE_CHOICES);
    expect(asked.choices.map((row) => row.kind)).toEqual([
      "no-remote",
      "offline-agent",
    ]);
    expect(asked.choicesLeft).toBe(2);
    expect(asked.plan).toBeNull();
    expect(asked.losesAccess).toBe("priya@contoso.com and the share link");

    const notesKey = folderKeyOf(LAPTOP, "/code/latency-notes");
    const answered = buildMoveOverview(INPUTS, {
      ...INITIAL_MOVE_CHOICES,
      offline: { "c-pool": "leave" },
      folders: { [notesKey]: "bring" },
      privateTicked: new Set(["c-scratch"]),
    });
    expect(answered.choicesLeft).toBe(0);
    expect(answered.plan).toEqual({
      to: { kind: "team", environmentId: "env-acme" },
      targetHostId: "host-box",
      privateChatIds: ["c-scratch"],
      leaveChatIds: ["c-pool"],
      cloudCopyChatIds: [],
      folders: [
        {
          sourceHostId: LAPTOP,
          folderPath: "/code/checkout-api",
          repo: { owner: "acme", repo: "checkout-api" },
          bring: true,
        },
        {
          sourceHostId: LAPTOP,
          folderPath: "/code/latency-notes",
          repo: null,
          bring: true,
        },
      ],
      bringUnpushedWork: true,
    });
  });
});
