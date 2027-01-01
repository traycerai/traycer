import { describe, expect, it } from "vitest";
import {
  buildMoveOverview as facts,
  INITIAL_MOVE_CHOICES,
  type MoveInputs,
} from "../task-move-facts";
import { taskMoveReason } from "../task-move-reason";
import { buildMoveOverview } from "./task-move-overview-helper";
import { INPUTS, LAPTOP, MINI } from "./task-move-fixtures";

describe("task move review model", () => {
  it("shows names only in access loss copy", () => {
    const inputs: MoveInputs = {
      ...INPUTS,
      names: new Map([["user-priya", "priya@contoso.com"]]),
    };
    const model = buildMoveOverview(inputs, INITIAL_MOVE_CHOICES);
    expect(model.access.lossLine).not.toContain("priya@contoso.com");
    expect(model.access.lossLine).toContain("Someone you invited loses access");
  });

  it.each([
    [
      "offline physical computer",
      {
        hostId: "mac",
        label: "MacBook",
        sandbox: false,
        off: true,
        sandboxState: null,
      },
    ],
    [
      "suspended sandbox",
      {
        hostId: "sandbox",
        label: "Build sandbox",
        sandbox: true,
        off: false,
        sandboxState: "suspended",
      },
    ],
  ] as const)("keeps an %s selectable without waking it", (_label, target) => {
    const model = buildMoveOverview(
      { ...INPUTS, targets: [{ ...target, providerIds: null }] },
      { ...INITIAL_MOVE_CHOICES, offline: { "c-pool": "sync" } },
    );
    expect(model.targetOptions[0]?.hostId).toBe(target.hostId);
    expect(model.computerSub).toBe("Moving won’t wake it.");
    expect(model.plan).not.toBeNull();
  });

  it.each([
    ["email", "someone@example.com"],
    ["host ID", MINI],
  ] as const)(
    "uses a generic name when the offline source label is its %s",
    (_kind, label) => {
      const preview = INPUTS.preview;
      if (preview === null) throw new Error("expected a preview");
      const model = buildMoveOverview(
        {
          ...INPUTS,
          chats: [INPUTS.chats[2]],
          sources: [{ hostId: MINI, label, state: "off" }],
          preview: {
            ...preview,
            blockingChats: [{ chatId: "c-pool", reason: "no-synced-copy" }],
          },
        },
        INITIAL_MOVE_CHOICES,
      );
      expect(model.bots.offlineChoices[0]?.computerLabel).toBe("a computer");
      expect(model.bots.offlineChoices[0]?.syncDisabledReason).toContain(
        "a computer",
      );
      expect(model.bots.offlineChoices[0]?.syncDisabledReason).not.toContain(
        label,
      );
    },
  );

  it.each([false, true])(
    "keeps Leave available for a held ID with a missing copy: %s",
    (missingCopy) => {
      const preview = INPUTS.preview;
      if (preview === null) throw new Error("expected a preview");
      const root = { ...INPUTS.chats[2], chatId: "shared-root" };
      const worker = {
        ...root,
        chatId: "worker-clash",
        parentChatId: root.chatId,
      };
      const inputs: MoveInputs = {
        ...INPUTS,
        chats: [root, worker],
        sources: [{ hostId: MINI, label: "Mac mini", state: "off" }],
        preview: {
          ...preview,
          blockingChats: missingCopy
            ? [
                { chatId: root.chatId, reason: "no-synced-copy" },
                { chatId: worker.chatId, reason: "owner-clash" },
              ]
            : [{ chatId: root.chatId, reason: "owner-clash" }],
        },
      };
      const syncChoices = {
        ...INITIAL_MOVE_CHOICES,
        offline: { [root.chatId]: "sync" as const },
      };
      const sync = buildMoveOverview(inputs, syncChoices);
      expect(
        taskMoveReason(facts(inputs, syncChoices), {
          viewerUserId: INPUTS.viewerUserId,
          names: INPUTS.names,
          sourceAdmin: false,
          planHandle: null,
          refusals: [],
          move: null,
          failed: false,
        }),
      ).toBeNull();
      expect(sync.bots.offlineChoices[0]?.syncDisabledReason).toContain(
        missingCopy ? "No synced copy" : "identity is already in use",
      );
      expect(sync.bots.offlineChoices[0]?.answer).toBeNull();
      expect(sync.plan).toBeNull();

      const leaveChoices = {
        ...INITIAL_MOVE_CHOICES,
        offline: { [root.chatId]: "leave" as const },
      };
      const leave = buildMoveOverview(
        { ...inputs, preview: null },
        leaveChoices,
      );
      expect(leave.bots.offlineChoices[0]?.answer).toBe("leave");
      expect(leave.plan).toBeNull();
      expect(
        buildMoveOverview(
          { ...inputs, preview: { ...preview, blockingChats: [] } },
          leaveChoices,
        ).plan,
      ).not.toBeNull();
    },
  );

  it("keeps distinct private and shared worker clashes editable until cleared and rechecked", () => {
    const preview = INPUTS.preview;
    if (preview === null) throw new Error("expected a preview");
    const own = { ...INPUTS.chats[0], chatId: "own-root", isPrivate: true };
    const ids = ["worker-a", "worker-b"];
    const other = {
      ...INPUTS.chats[1],
      chatId: "other-root",
      ownerUserId: "user-other",
    };
    const chats = [own, other].flatMap((root) => [
      root,
      ...ids.map((chatId) => ({ ...root, chatId, parentChatId: root.chatId })),
    ]);
    const inputs: MoveInputs = {
      ...INPUTS,
      chats,
      preview: {
        ...preview,
        blockingChats: ids.map((chatId) => ({ chatId, reason: "owner-clash" })),
      },
    };
    const choices = {
      ...INITIAL_MOVE_CHOICES,
      privateTicked: new Set([own.chatId]),
    };
    const blocked = buildMoveOverview(inputs, choices);
    expect(
      taskMoveReason(facts(inputs, choices), {
        viewerUserId: INPUTS.viewerUserId,
        names: INPUTS.names,
        sourceAdmin: false,
        planHandle: null,
        refusals: [],
        move: null,
        failed: false,
      }),
    ).toBeNull();
    expect(blocked.privateSection?.privateBots).toMatchObject([
      { chatId: own.chatId, ticked: true },
    ]);
    expect(blocked.privateSection?.privateBots[0]?.refusal).toContain(
      "identity is already in use",
    );
    expect(blocked.plan).toBeNull();
    const clearedChoices = INITIAL_MOVE_CHOICES;
    const checking = buildMoveOverview(
      { ...inputs, preview: null },
      clearedChoices,
    );
    expect(checking.privateSection?.privateBots[0]?.ticked).toBe(false);
    expect(checking.plan).toBeNull();
    expect(
      buildMoveOverview(
        { ...inputs, preview: { ...preview, blockingChats: [] } },
        clearedChoices,
      ).plan,
    ).not.toBeNull();
  });

  it("warns about local Git changes and hides the warning when the source is clean", () => {
    expect(
      buildMoveOverview(INPUTS, INITIAL_MOVE_CHOICES).localGit
        ?.dirtyWorkspaces[0]?.detailLine,
    ).toBe("4 uncommitted files, 3 unpushed commits");
    const clean: MoveInputs = {
      ...INPUTS,
      sources: INPUTS.sources
        .filter((source) => source.state === "ok")
        .map((source) => ({
          ...source,
          facts: {
            ...source.facts,
            folders: source.facts.folders.map((folder) => ({
              ...folder,
              uncommittedFiles: 0,
              unpushedCommits: 0,
            })),
          },
        })),
    };
    expect(buildMoveOverview(clean, INITIAL_MOVE_CHOICES).localGit).toBeNull();
  });

  it("keeps the last-synced-copy choice disabled when the preview says there is no synced copy", () => {
    const preview = INPUTS.preview;
    if (preview === null) throw new Error("expected a preview");
    const model = buildMoveOverview(
      {
        ...INPUTS,
        preview: {
          ...preview,
          blockingChats: [{ chatId: "c-pool", reason: "no-synced-copy" }],
        },
      },
      INITIAL_MOVE_CHOICES,
    );
    expect(model.bots.offlineChoices[0]?.chatId).toBe("c-pool");
    expect(model.bots.offlineChoices[0]?.syncDisabledReason).toMatch(
      /synced copy/i,
    );
    expect(model.draftPlan?.cloudCopyChatIds).toContain("c-pool");
  });

  it.each([
    "too-large",
    "transfer-open",
    "repair-open",
    "quarantined",
    "unknown",
  ] as const)(
    "keeps Leave available when an offline copy cannot sync: %s",
    (reason) => {
      const preview = INPUTS.preview;
      if (preview === null) throw new Error("expected a preview");
      const inputs: MoveInputs = {
        ...INPUTS,
        preview: {
          ...preview,
          blockingChats:
            reason === "too-large"
              ? [{ chatId: "c-pool", reason, historyBytes: 4_000_000 }]
              : [{ chatId: "c-pool", reason }],
        },
      };
      const sync = buildMoveOverview(inputs, {
        ...INITIAL_MOVE_CHOICES,
        offline: { "c-pool": "sync" },
      });
      expect(sync.bots.offlineChoices[0].answer).toBeNull();
      expect(sync.bots.offlineChoices[0].syncDisabledReason).toBeTruthy();
      expect(sync.choicesLeft).toBe(1);
      expect(sync.plan).toBeNull();
      const model = buildMoveOverview(inputs, {
        ...INITIAL_MOVE_CHOICES,
        offline: { "c-pool": "leave" },
      });
      const choice = model.bots.offlineChoices.find(
        (row) => row.chatId === "c-pool",
      );
      expect(choice?.answer).toBe("leave");
      expect(model.plan?.leaveChatIds).toContain("c-pool");
      expect(model.choicesLeft).toBe(0);
    },
  );

  it("discloses private children under shared bots and explains what a freeze stops", () => {
    const inputs: MoveInputs = {
      ...INPUTS,
      chats: INPUTS.chats.map((chat) =>
        chat.chatId === "c-scratch" ? { ...chat, parentChatId: "C-API" } : chat,
      ),
      activeTurnChatIds: new Set(["c-api"]),
      runningShellChatIds: new Set(["c-notes"]),
    };
    const model = buildMoveOverview(inputs, INITIAL_MOVE_CHOICES);
    expect(model.privateSection?.privateUnderSharedWarning).toContain(
      "private sub-bot",
    );
    expect(model.privateSection?.privateBots).toEqual([]);
    expect(model.bots.freezeStopNote).toBe(
      "Running shells stop when the move starts. Active turns must finish or be stopped.",
    );
  });

  it("does not warn about sharing children of a tree left behind", () => {
    const model = buildMoveOverview(
      {
        ...INPUTS,
        chats: INPUTS.chats.map((chat) =>
          chat.chatId === "c-scratch"
            ? { ...chat, parentChatId: "c-pool" }
            : chat,
        ),
      },
      { ...INITIAL_MOVE_CHOICES, offline: { "c-pool": "leave" } },
    );

    expect(model.plan?.leaveChatIds).toContain("c-pool");
    expect(model.privateSection?.privateUnderSharedWarning ?? null).toBeNull();
  });

  it("unticks a private bot on Leave and ignores its advisory clash", () => {
    const preview = INPUTS.preview;
    if (preview === null) throw new Error("expected a preview");
    const model = buildMoveOverview(
      {
        ...INPUTS,
        chats: INPUTS.chats.map((chat) =>
          chat.chatId === "c-scratch" ? { ...chat, hostId: MINI } : chat,
        ),
        preview: {
          ...preview,
          blockingChats: [{ chatId: "c-scratch", reason: "owner-clash" }],
        },
      },
      {
        ...INITIAL_MOVE_CHOICES,
        privateTicked: new Set(["c-scratch"]),
        offline: { "c-pool": "sync", "c-scratch": "leave" },
      },
    );

    expect(model.plan?.leaveChatIds).toEqual([]);
    expect(model.plan?.privateChatIds).toEqual([]);
    expect(model.privateSection?.privateBots[0]?.ticked).toBe(false);
    expect(model.privateSection?.privateBots[0]?.refusal).toContain(
      "identity is already in use",
    );
    expect(model.privateSection?.summaryLine).toBe(
      "1 private bot stays with you",
    );
  });

  it("names the computer holding the member without a synced copy", () => {
    if (INPUTS.preview === null) throw new Error("expected a preview");
    const model = buildMoveOverview(
      {
        ...INPUTS,
        chats: INPUTS.chats.map((chat) =>
          chat.chatId === "c-pool" ? { ...chat, parentChatId: "c-api" } : chat,
        ),
        sources: INPUTS.sources.map(({ hostId, label }) => ({
          hostId,
          label,
          state: "off",
        })),
        preview: {
          ...INPUTS.preview,
          blockingChats: [{ chatId: "c-pool", reason: "no-synced-copy" }],
        },
      },
      INITIAL_MOVE_CHOICES,
    );

    const choice = model.bots.offlineChoices.find(
      (row) => row.chatId === "c-api",
    );
    expect(choice?.computerLabel).toBe("MacBook Pro");
    expect(choice?.syncDisabledReason).toContain("Mac mini");
  });

  it("only includes shared chats in the start plan", () => {
    const inputs: MoveInputs = {
      ...INPUTS,
      chats: INPUTS.chats.map((chat) =>
        chat.chatId === "c-scratch" ? { ...chat, hostId: MINI } : chat,
      ),
    };
    const model = buildMoveOverview(inputs, {
      ...INITIAL_MOVE_CHOICES,
      offline: { "c-pool": "sync", "c-scratch": "sync" },
    });
    expect(model.plan?.cloudCopyChatIds).not.toContain("c-scratch");
    expect(model.plan?.to).toEqual({ kind: "team", environmentId: "env-acme" });
    expect(
      model.setupSnapshot.movingBots.some((bot) => bot.chatId === "c-scratch"),
    ).toBe(false);
    expect(
      model.setupSnapshot.movingBots.some((bot) => bot.chatId === "c-api"),
    ).toBe(true);
    expect(model.bots.countLine).toContain("bots");
  });

  it("shows source check failure as a Local Git warning", () => {
    const inputs: MoveInputs = {
      ...INPUTS,
      sources: INPUTS.sources.map((source) =>
        source.state === "ok"
          ? {
              ...source,
              facts: {
                ...source.facts,
                folders: source.facts.folders.map((folder) => ({
                  ...folder,
                  uncommittedFiles: 0,
                  unpushedCommits: 0,
                  checkFailed: true,
                })),
              },
            }
          : source,
      ),
    };
    expect(
      buildMoveOverview(inputs, INITIAL_MOVE_CHOICES).localGit?.subLine,
    ).toContain("Couldn’t check local Git on checkout-api");
  });

  it("capitalizes loss copy and reports plural access losses", () => {
    const preview = INPUTS.preview;
    if (preview === null) throw new Error("expected preview");
    const model = buildMoveOverview(
      {
        ...INPUTS,
        preview: {
          ...preview,
          losesAccess: [{ kind: "unknown" }, { kind: "link" }],
        },
      },
      INITIAL_MOVE_CHOICES,
    );
    expect(model.access.lossLine).toBe(
      "Others lose access; share link stops working.",
    );
    const invited = buildMoveOverview(
      {
        ...INPUTS,
        preview: {
          ...preview,
          losesAccess: [
            { kind: "person", userId: "one" },
            { kind: "person", userId: "two" },
          ],
        },
        names: new Map(),
      },
      INITIAL_MOVE_CHOICES,
    );
    expect(invited.access.lossLine).toBe("2 people you invited lose access.");
  });

  it("sorts awake and online target computers before suspended and offline targets", () => {
    const model = buildMoveOverview(
      {
        ...INPUTS,
        targets: [
          {
            hostId: "off",
            label: "Offline",
            sandbox: false,
            providerIds: null,
            off: true,
            sandboxState: null,
          },
          {
            hostId: "suspended",
            label: "Suspended",
            sandbox: true,
            providerIds: null,
            off: false,
            sandboxState: "suspended",
          },
          {
            hostId: "awake",
            label: "Awake",
            sandbox: true,
            providerIds: null,
            off: false,
            sandboxState: "awake",
          },
          {
            hostId: "online",
            label: "Online",
            sandbox: false,
            providerIds: null,
            off: false,
            sandboxState: null,
          },
        ],
      },
      INITIAL_MOVE_CHOICES,
    );
    expect(model.targetOptions.map((target) => target.hostId)).toEqual([
      "awake",
      "online",
      "off",
      "suspended",
    ]);
  });

  it("keeps partial Git facts and warns when source facts are truncated or errored", () => {
    const source = INPUTS.sources[0];
    if (source.state !== "ok") throw new Error("expected laptop source");
    const model = buildMoveOverview(
      {
        ...INPUTS,
        sources: [
          { ...source, facts: { ...source.facts, truncated: true } },
          { hostId: MINI, label: "Mac mini", state: "error" },
        ],
      },
      INITIAL_MOVE_CHOICES,
    );
    expect(model.localGit?.dirtyWorkspaces[0]?.detailLine).toBe(
      "4 uncommitted files, 3 unpushed commits",
    );
    expect(model.localGit?.subLine).toContain(
      "Some local details on MacBook Pro couldn’t be checked.",
    );
    expect(model.localGit?.subLine).toContain("Couldn’t check Mac mini.");
  });

  it("keeps source facts keyed to the authoritative host/chat pair", () => {
    const authoritative = INPUTS.sources[0];
    if (authoritative.state !== "ok") throw new Error("expected laptop source");
    const stale: MoveInputs["sources"][number] = {
      hostId: "other-host",
      label: "Other host",
      state: "ok",
      facts: {
        truncated: false,
        chats: [
          {
            chatId: "c-api",
            folderPaths: ["/wrong"],
            requestedSecrets: ["WRONG_KEY"],
            mcpServers: [],
          },
        ],
        folders: [
          {
            folderPath: "/wrong",
            workspacePath: "/wrong",
            unpushedCommits: 80,
            uncommittedFiles: 5,
            checkFailed: false,
          },
        ],
      },
    };
    const model = buildMoveOverview(
      { ...INPUTS, sources: [authoritative, stale] },
      INITIAL_MOVE_CHOICES,
    );
    expect(model.localGit?.dirtyWorkspaces).toHaveLength(1);
    expect(model.localGit?.dirtyWorkspaces[0]?.detailLine).toContain(
      "4 uncommitted files",
    );
    expect(
      model.setup.secrets.some((secret) => secret.key === "WRONG_KEY"),
    ).toBe(false);
  });

  it.each([
    { reach: false, status: "check-on-host" },
    { reach: true, status: "missing" },
  ])(
    "checks a computer against the destination's secrets only once they reach it ($reach)",
    ({ reach, status }) => {
      const model = buildMoveOverview(
        { ...INPUTS, secretsReachComputers: reach },
        INITIAL_MOVE_CHOICES,
      );
      expect(model.setup.secrets.map((row) => [row.key, row.status])).toEqual([
        ["STRIPE_KEY", status],
      ]);
    },
  );

  it("separates shell and turn stop copy and keeps failed checks with capped dirty counts", () => {
    const source = INPUTS.sources[0];
    if (source.state !== "ok") throw new Error("expected laptop source");
    const model = buildMoveOverview(
      {
        ...INPUTS,
        chats: [
          ...INPUTS.chats,
          {
            chatId: "c-shell",
            title: "Shell",
            hostId: LAPTOP,
            ownerUserId: "user-me",
            isPrivate: false,
            providerId: null,
            parentChatId: null,
            chatKind: "agent",
            appearance: null,
            publishedAt: null,
          },
        ],
        sources: [
          {
            ...source,
            facts: {
              ...source.facts,
              folders: source.facts.folders.map((folder) => ({
                ...folder,
                unpushedCommits: 125,
                checkFailed: true,
              })),
            },
          },
        ],
        activeTurnChatIds: new Set(["c-api"]),
        runningShellChatIds: new Set(["c-shell"]),
      },
      INITIAL_MOVE_CHOICES,
    );
    expect(model.bots.freezeStopNote).toBe(
      "Running shells stop when the move starts. Active turns must finish or be stopped.",
    );
    expect(model.localGit?.dirtyWorkspaces[0]?.detailLine).toContain(
      "100+ unpushed commits",
    );
    expect(model.localGit?.subLine).toContain(
      "Couldn’t check checkout-api and latency-notes.",
    );
  });

  it("reports admin-only governance for a move to the team", () => {
    const model = buildMoveOverview(
      {
        ...INPUTS,
        teamName: "Acme Platform",
      },
      INITIAL_MOVE_CHOICES,
    );
    expect(model.access.governanceLine).toBe(
      "Only an admin in Acme Platform can move it out.",
    );
  });
});
