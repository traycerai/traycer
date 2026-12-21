import { describe, expect, it } from "vitest";
import {
  buildMoveOverview,
  folderKeyOf,
  INITIAL_MOVE_CHOICES,
  type MoveChoices,
  type MoveInputs,
  type SourceComputer,
  type TargetComputer,
} from "../task-move-overview";
import { INPUTS, LAPTOP, MINI } from "./task-move-fixtures";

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
    });
    expect(answered.choicesLeft).toBe(0);
    expect(answered.plan).toMatchObject({
      to: { kind: "team", environmentId: "env-acme" },
      targetHostId: "host-box",
      folders: [
        {
          sourceHostId: LAPTOP,
          folderPath: "/code/checkout-api",
          workspacePath: "/code/checkout-api",
          repo: { owner: "acme", repo: "checkout-api" },
          bring: true,
        },
        {
          sourceHostId: LAPTOP,
          folderPath: "/code/latency-notes",
          workspacePath: "/code/latency-notes",
          repo: null,
          bring: true,
        },
      ],
    });
  });
});

const API_KEY = folderKeyOf(LAPTOP, "/code/checkout-api");
const NOTES_KEY = folderKeyOf(LAPTOP, "/code/latency-notes");

const ANSWERED: MoveChoices = {
  ...INITIAL_MOVE_CHOICES,
  offline: { "c-pool": "leave" },
  folders: { [NOTES_KEY]: "bring" },
};

function withPreview(
  preview: Partial<NonNullable<MoveInputs["preview"]>>,
): MoveInputs {
  if (INPUTS.preview === null) throw new Error("expected a preview");
  return { ...INPUTS, preview: { ...INPUTS.preview, ...preview } };
}

function laptopOk(): Extract<SourceComputer, { state: "ok" }> {
  const laptop = INPUTS.sources.find((source) => source.hostId === LAPTOP);
  if (laptop?.state !== "ok") throw new Error("expected the laptop facts");
  return laptop;
}

function withFolder(
  folderPath: string,
  change: Partial<
    Extract<SourceComputer, { state: "ok" }>["facts"]["folders"][number]
  >,
): MoveInputs {
  const laptop = laptopOk();
  return {
    ...INPUTS,
    sources: [
      {
        ...laptop,
        facts: {
          ...laptop.facts,
          folders: laptop.facts.folders.map((folder) =>
            folder.folderPath === folderPath
              ? { ...folder, ...change }
              : folder,
          ),
        },
      },
      ...INPUTS.sources.filter((source) => source.hostId !== LAPTOP),
    ],
  };
}

describe("buildMoveOverview plan fields", () => {
  it("sends a switched-off computer's chat in cloudCopyChatIds when synced, in leaveChatIds when left", () => {
    const synced = buildMoveOverview(INPUTS, {
      ...ANSWERED,
      offline: { "c-pool": "sync" },
    });
    expect(synced.plan?.cloudCopyChatIds).toEqual(["c-pool"]);
    expect(synced.plan?.leaveChatIds).toEqual([]);

    const left = buildMoveOverview(INPUTS, ANSWERED);
    expect(left.plan?.cloudCopyChatIds).toEqual([]);
    expect(left.plan?.leaveChatIds).toEqual(["c-pool"]);
  });

  it("moves every chat of an outdated computer from its synced copy, with a note and no choice", () => {
    const outdated: MoveInputs = {
      ...INPUTS,
      sources: [
        { hostId: LAPTOP, label: "MacBook Pro", state: "outdated" },
        ...INPUTS.sources.filter((source) => source.hostId !== LAPTOP),
      ],
    };
    const overview = buildMoveOverview(outdated, ANSWERED);
    expect(overview.choices.map((row) => row.kind)).toEqual(["offline-agent"]);
    expect(overview.notes).toContain(
      "MacBook Pro needs an update to take part. Its 2 agents move from the last synced copy.",
    );
    expect(overview.plan?.cloudCopyChatIds).toEqual(
      expect.arrayContaining(["c-api", "c-notes"]),
    );
  });

  it("sends a ticked private agent in privateChatIds and leaves the others out", () => {
    const plan = buildMoveOverview(INPUTS, {
      ...ANSWERED,
      privateTicked: new Set(["c-scratch"]),
    }).plan;
    expect(plan?.privateChatIds).toEqual(["c-scratch"]);
    expect(buildMoveOverview(INPUTS, ANSWERED).plan?.privateChatIds).toEqual(
      [],
    );
  });

  it("keeps a ticked private agent on a switched-off computer out of the plan when it is left, and the overview agrees", () => {
    const inputs: MoveInputs = {
      ...INPUTS,
      chats: INPUTS.chats.map((chat) =>
        chat.chatId === "c-scratch" ? { ...chat, hostId: MINI } : chat,
      ),
    };
    const choices = {
      ...ANSWERED,
      offline: { "c-pool": "leave", "c-scratch": "leave" },
      privateTicked: new Set(["c-scratch"]),
    } satisfies MoveChoices;
    const left = buildMoveOverview(inputs, choices);
    expect(left.plan?.privateChatIds).toEqual([]);
    expect(left.plan?.leaveChatIds).toContain("c-scratch");
    expect(left.comesAlong).toBe("2 agents and their 2 folders");
    const synced = buildMoveOverview(inputs, {
      ...choices,
      offline: { "c-pool": "leave", "c-scratch": "sync" },
    });
    expect(synced.plan?.privateChatIds).toEqual(["c-scratch"]);
    expect(synced.plan?.cloudCopyChatIds).toEqual(["c-scratch"]);
  });

  it("sends bring false for a repo the team connection does not cover, without a question", () => {
    const uncovered = withPreview({
      repos: [
        { repo: { owner: "acme", repo: "checkout-api" }, covered: false },
      ],
    });
    const overview = buildMoveOverview(uncovered, ANSWERED);
    expect(overview.choices.map((row) => row.kind)).toEqual([
      "no-remote",
      "offline-agent",
    ]);
    expect(overview.plan?.folders[0]).toMatchObject({
      folderPath: "/code/checkout-api",
      bring: false,
    });
    expect(overview.notes).toContain(
      "Acme Platform's GitHub connection does not include acme/checkout-api. Its agents move without its code.",
    );
  });

  it("sends the unpushed-work tick as bringUnpushedWork", () => {
    const off = buildMoveOverview(INPUTS, {
      ...ANSWERED,
      bringUnpushedWork: false,
    });
    expect(off.plan?.bringUnpushedWork).toBe(false);
    expect(off.unpushed?.sub).toContain("stay on MacBook Pro");
  });

  it("says what a copied folder leaves behind only when the folder is copied", () => {
    expect(buildMoveOverview(INPUTS, ANSWERED).staysBehind).toEqual([
      "From latency-notes: files .gitignore leaves out, git repositories inside it, empty folders, and files MacBook Pro can’t read.",
    ]);
    const left = buildMoveOverview(INPUTS, {
      ...ANSWERED,
      folders: { [NOTES_KEY]: "leave" },
    });
    expect(left.staysBehind).toEqual([]);

    const twoCopied = buildMoveOverview(
      withFolder("/code/checkout-api", { repo: null }),
      { ...ANSWERED, folders: { [NOTES_KEY]: "bring", [API_KEY]: "bring" } },
    );
    expect(twoCopied.staysBehind).toEqual([
      "From checkout-api and latency-notes: files .gitignore leaves out, git repositories inside them, empty folders, and files MacBook Pro can’t read.",
    ]);
  });

  it("keeps a copied folder out of the unpushed-work tick, which it does not govern", () => {
    const notesWithWork = withFolder("/code/latency-notes", {
      unpushedCommits: 5,
      editedFiles: 1,
    });
    expect(buildMoveOverview(notesWithWork, ANSWERED).unpushed?.sub).toBe(
      "3 commits and 6 files in checkout-api. Only build-box-01 can open it. Deleted once applied.",
    );
    const onlyCopied: MoveInputs = {
      ...notesWithWork,
      sources: notesWithWork.sources.map((source) =>
        source.state === "ok"
          ? {
              ...source,
              facts: {
                ...source.facts,
                folders: source.facts.folders.map((folder) =>
                  folder.repo === null
                    ? folder
                    : {
                        ...folder,
                        unpushedCommits: 0,
                        editedFiles: 0,
                        newFiles: 0,
                      },
                ),
              },
            }
          : source,
      ),
    };
    expect(buildMoveOverview(onlyCopied, ANSWERED).unpushed).toBeNull();
  });
});

describe("buildMoveOverview folders the move does not bring", () => {
  it("asks nothing about such a folder, leaves it out of the tick, and says why once per reason", () => {
    const overview = buildMoveOverview(
      withPreview({
        foldersNotBrought: [
          {
            sourceHostId: LAPTOP,
            folderPath: "/code/checkout-api",
            reason: "other-members-computer",
          },
          {
            sourceHostId: LAPTOP,
            folderPath: "/code/latency-notes",
            reason: "no-remote-to-person",
          },
          {
            sourceHostId: "host-x",
            folderPath: "/code/web",
            reason: "unknown",
          },
        ],
      }),
      { ...INITIAL_MOVE_CHOICES, offline: { "c-pool": "leave" } },
    );
    expect(overview.choices.map((row) => row.kind)).toEqual(["offline-agent"]);
    expect(overview.unpushed).toBeNull();
    expect(overview.plan?.folders.map((folder) => folder.bring)).toEqual([
      false,
      false,
    ]);
    expect(overview.staysBehind).toEqual([
      "checkout-api stays on MacBook Pro. Its agents move without its code.",
      "latency-notes stays on MacBook Pro. Only repositories on GitHub come to your computer, so its agents move without its code.",
      "web stays behind. Its agents move without its code.",
    ]);
    expect(overview.comesAlong).toBe("2 agents");
  });

  it("says what stays when the folder's computer cannot send code to the target: a folder with no remote, or a repository's unpushed work", () => {
    const overview = buildMoveOverview(
      withPreview({
        foldersNotBrought: ["/code/latency-notes", "/code/checkout-api"].map(
          (folderPath) => ({
            sourceHostId: LAPTOP,
            folderPath,
            reason: "no-common-owner" as const,
          }),
        ),
      }),
      ANSWERED,
    );
    expect(overview.staysBehind).toEqual([
      "latency-notes stays on MacBook Pro, which cannot send code to build-box-01. Its agents move without its code.",
      "Unpushed work in checkout-api stays on MacBook Pro, which cannot send it to build-box-01.",
    ]);
    // The repository still comes; only its work stays, said once, and the
    // plan still asks for the work so the preview keeps naming it.
    expect(overview.plan?.folders.map((folder) => folder.bring)).toEqual([
      true,
      false,
    ]);
    expect(overview.plan?.bringUnpushedWork).toBe(true);
    expect(overview.unpushed).toBeNull();
  });

  it("asks nothing about a folder with no remote until the preview answers, and nothing once it says the folder stays", () => {
    const toPerson = (preview: MoveInputs["preview"]): MoveInputs => ({
      ...INPUTS,
      direction: "team-to-person",
      preview,
    });
    const unread = buildMoveOverview(toPerson(null), INITIAL_MOVE_CHOICES);
    expect(unread.choices.map((row) => row.kind)).not.toContain("no-remote");
    const overview = buildMoveOverview(
      toPerson(
        withPreview({
          foldersNotBrought: [
            {
              sourceHostId: LAPTOP,
              folderPath: "/code/latency-notes",
              reason: "no-remote-to-person",
            },
          ],
        }).preview,
      ),
      INITIAL_MOVE_CHOICES,
    );
    expect(overview.choices.map((row) => row.kind)).not.toContain("no-remote");
    expect(overview.staysBehind).toContain(
      "latency-notes stays on MacBook Pro. Only repositories on GitHub come to your computer, so its agents move without its code.",
    );
  });

  it("joins folders that stay for the same reason in one sentence", () => {
    const overview = buildMoveOverview(
      withPreview({
        foldersNotBrought: ["/code/checkout-api", "/code/latency-notes"].map(
          (folderPath) => ({
            sourceHostId: LAPTOP,
            folderPath,
            reason: "no-remote-to-person" as const,
          }),
        ),
      }),
      ANSWERED,
    );
    expect(overview.staysBehind).toEqual([
      "checkout-api and latency-notes stay on MacBook Pro. Only repositories on GitHub come to your computer, so their agents move without their code.",
    ]);
  });

  it("says which repos a person's computer needs only while its repos are being read; once read, a missing one is asked about", () => {
    const repos = [
      { owner: "acme", repo: "checkout-api" },
      { owner: "acme", repo: "web" },
    ];
    const physical = INPUTS.targets[0];
    const withTarget = (target: TargetComputer): MoveInputs => ({
      ...withPreview({ reposNeededOnTarget: repos }),
      direction: "team-to-person",
      targets: [target],
    });
    const unread = buildMoveOverview(
      withTarget({ ...physical, clonePaths: null }),
      ANSWERED,
    );
    expect(unread.reposNeeded).toBe(
      "build-box-01 needs its own copy of acme/checkout-api and acme/web. Agents whose repository it lacks move without the code.",
    );
    const read = buildMoveOverview(
      withTarget({ ...physical, clonePaths: new Map() }),
      ANSWERED,
    );
    expect(read.reposNeeded).toBeNull();
    expect(read.choices.map((row) => row.kind)).toContain("repo-missing");
    expect(
      buildMoveOverview(withTarget({ ...physical, sandbox: true }), ANSWERED)
        .reposNeeded,
    ).toBeNull();
    expect(buildMoveOverview(INPUTS, ANSWERED).reposNeeded).toBeNull();
  });
});

describe("buildMoveOverview coverage of repos whose folders stay", () => {
  const stays = (folderPath: string) => ({
    sourceHostId: LAPTOP,
    folderPath,
    reason: "other-members-computer" as const,
  });
  const notIncluded =
    "Acme Platform's GitHub connection does not include acme/checkout-api. Its agents move without its code.";

  it("says nothing about coverage for a repo whose only folder stays, and says why it stays once", () => {
    const overview = buildMoveOverview(
      withPreview({
        repos: [],
        foldersNotBrought: [stays("/code/checkout-api")],
      }),
      ANSWERED,
    );
    expect(overview.notes).not.toContain(notIncluded);
    expect(
      overview.staysBehind.filter((line) => line.startsWith("checkout-api")),
    ).toEqual([
      "checkout-api stays on MacBook Pro. Its agents move without its code.",
    ]);
  });

  it("still names a repo the connection does not cover when one of its folders travels", () => {
    const laptop = laptopOk();
    const twoFolders: MoveInputs = {
      ...INPUTS,
      sources: [
        {
          ...laptop,
          facts: {
            chats: laptop.facts.chats.map((chat) =>
              chat.chatId === "c-notes"
                ? { ...chat, folderPaths: ["/code/checkout-copy"] }
                : chat,
            ),
            folders: laptop.facts.folders.map((folder) =>
              folder.repo === null
                ? {
                    ...folder,
                    folderPath: "/code/checkout-copy",
                    repo: { owner: "acme", repo: "checkout-api" },
                  }
                : folder,
            ),
          },
        },
        ...INPUTS.sources.filter((source) => source.hostId !== LAPTOP),
      ],
    };
    const withCoverage = (covered: boolean): MoveInputs => ({
      ...twoFolders,
      preview:
        INPUTS.preview === null
          ? null
          : {
              ...INPUTS.preview,
              repos: [
                { repo: { owner: "acme", repo: "checkout-api" }, covered },
              ],
              foldersNotBrought: [stays("/code/checkout-copy")],
            },
    });
    expect(buildMoveOverview(withCoverage(false), ANSWERED).notes).toContain(
      notIncluded,
    );
    expect(buildMoveOverview(withCoverage(true), ANSWERED).notes).not.toContain(
      notIncluded,
    );
  });
});

describe("buildMoveOverview folders not on GitHub", () => {
  // The facts say only that a folder has no GitHub repo: it may be a plain
  // folder, a repository with no remote, or one hosted elsewhere.
  it("never calls such a folder not a git repo, asked about or not brought", () => {
    const asked = buildMoveOverview(INPUTS, INITIAL_MOVE_CHOICES);
    expect(asked.choices.find((row) => row.kind === "no-remote")).toMatchObject(
      {
        question: "latency-notes is not on GitHub. Should it come along?",
      },
    );
    const stays = buildMoveOverview(
      withPreview({
        foldersNotBrought: [
          {
            sourceHostId: LAPTOP,
            folderPath: "/code/latency-notes",
            reason: "other-members-computer",
          },
        ],
      }),
      ANSWERED,
    );
    expect(stays.folders.find((row) => row.name === "latency-notes")?.sub).toBe(
      "1 agent · not on GitHub",
    );
  });
});

describe("buildMoveOverview questions", () => {
  const physical: TargetComputer = {
    hostId: "host-desk",
    label: "desk-01",
    sandbox: false,
    clonePaths: new Map(),
    providerIds: null,
    off: false,
  };
  const sandbox: TargetComputer = {
    hostId: "host-sbx",
    label: "Team sandbox",
    sandbox: true,
    clonePaths: null,
    providerIds: null,
    off: false,
  };

  it("lets a computer that is off take a move that brings it no folder, never picks it for the person, and refuses it when a folder must travel", () => {
    const off: TargetComputer = { ...physical, off: true };
    const noFolders: MoveInputs = { ...INPUTS, sources: [] };
    const unpicked = buildMoveOverview(
      { ...noFolders, targets: [off, sandbox] },
      INITIAL_MOVE_CHOICES,
    );
    expect(unpicked.target?.hostId).toBe("host-sbx");
    const picked = buildMoveOverview(
      { ...noFolders, targets: [off, sandbox] },
      { ...ANSWERED, targetHostId: off.hostId },
    );
    expect(picked.target?.hostId).toBe("host-desk");
    expect(picked.runsOn).toBe("Agents arrive on desk-01 when it is next on.");
    expect(picked.targetOptions[0]).toMatchObject({
      note: "is off",
      pickable: true,
    });
    const withFolder = buildMoveOverview(
      { ...INPUTS, targets: [off, sandbox] },
      { ...ANSWERED, targetHostId: off.hostId },
    );
    expect(withFolder.target?.hostId).toBe("host-sbx");
    expect(withFolder.targetOptions[0]?.pickable).toBe(false);
  });

  it("keeps a computer that is off pickable when the only folder's repo moves without its code", () => {
    const off: TargetComputer = { ...physical, off: true };
    const laptop = laptopOk();
    const apiOnly: MoveInputs = {
      ...withPreview({
        repos: [
          { repo: { owner: "acme", repo: "checkout-api" }, covered: false },
        ],
      }),
      sources: [
        {
          ...laptop,
          facts: {
            ...laptop.facts,
            folders: laptop.facts.folders.filter(
              (folder) => folder.repo !== null,
            ),
          },
        },
      ],
      targets: [off, sandbox],
    };
    const overview = buildMoveOverview(apiOnly, ANSWERED);
    expect(overview.targetOptions[0]).toMatchObject({ pickable: true });
  });

  it("asks for a repo a physical target lacks, offering the team sandbox and 'without code'", () => {
    const overview = buildMoveOverview(
      { ...INPUTS, targets: [physical, sandbox] },
      { ...ANSWERED, targetHostId: "host-desk" },
    );
    const missing = overview.choices.find((row) => row.kind === "repo-missing");
    expect(missing).toMatchObject({
      kind: "repo-missing",
      folderKey: API_KEY,
      sandbox: { hostId: "host-sbx", label: "Team sandbox" },
      answer: null,
    });
    expect(overview.plan).toBeNull();

    const answered = buildMoveOverview(
      { ...INPUTS, targets: [physical, sandbox] },
      {
        ...ANSWERED,
        targetHostId: "host-desk",
        folders: { ...ANSWERED.folders, [API_KEY]: "leave" },
      },
    );
    expect(answered.plan?.folders[0]?.bring).toBe(false);
  });

  it("asks about a busy folder only while its unpushed work is ticked", () => {
    const busy = withFolder("/code/checkout-api", {
      limits: ["operation-in-progress"],
    });
    const asked = buildMoveOverview(busy, ANSWERED);
    expect(asked.choices.map((row) => row.kind)).toContain("folder-busy");
    expect(asked.plan).toBeNull();

    const unticked = buildMoveOverview(busy, {
      ...ANSWERED,
      bringUnpushedWork: false,
    });
    expect(unticked.choices.map((row) => row.kind)).not.toContain(
      "folder-busy",
    );

    const busyKey = asked.choices.find(
      (row) => row.kind === "folder-busy",
    )?.folderKey;
    if (busyKey === undefined) throw new Error("expected the busy question");
    const left = buildMoveOverview(busy, {
      ...ANSWERED,
      folders: { ...ANSWERED.folders, [busyKey]: "leave" },
    });
    expect(left.plan?.folders[0]?.bring).toBe(false);
  });

  it("asks about a busy copied folder with the tick off, since it comes whole", () => {
    const busy = withFolder("/code/latency-notes", {
      unpushedCommits: 2,
      limits: ["operation-in-progress"],
    });
    const unticked = buildMoveOverview(busy, {
      ...ANSWERED,
      bringUnpushedWork: false,
    });
    expect(unticked.choices).toContainEqual(
      expect.objectContaining({ kind: "folder-busy" }),
    );
  });

  it("says a provider the target has no account for will ask for a model, and nothing when accounts are unread", () => {
    const withProviders = (
      providerIds: ReadonlySet<string> | null,
    ): MoveInputs => ({
      ...INPUTS,
      chats: INPUTS.chats.map((chat) =>
        chat.chatId === "c-api" ? { ...chat, providerId: "codex" } : chat,
      ),
      targets: INPUTS.targets.map((target) => ({ ...target, providerIds })),
    });
    expect(
      buildMoveOverview(withProviders(new Set(["claude"])), ANSWERED).notes,
    ).toContain(
      "Find the p99 regression will ask for a model on its next message.",
    );
    expect(buildMoveOverview(withProviders(null), ANSWERED).notes).toEqual([]);
  });
});

describe("buildMoveOverview blockers", () => {
  it("turns refusal codes into sentences, an unknown one into the generic line, and holds the plan", () => {
    const overview = buildMoveOverview(
      withPreview({ refusals: ["PLAN_REQUIRED", "UNKNOWN"] }),
      ANSWERED,
    );
    expect(overview.blockers).toEqual([
      "Acme Platform needs a paid plan to take this task.",
      "This task can't be moved right now.",
    ]);
    expect(overview.plan).toBeNull();
  });

  it("blocks on a shared agent whose history is too large, and not on a private one", () => {
    const large = withPreview({
      blockingChats: [
        { chatId: "c-api", reason: "too-large", historyBytes: 38_000_000 },
      ],
    });
    const overview = buildMoveOverview(large, ANSWERED);
    expect(overview.blockers).toEqual([
      "Find the p99 regression (38 MB): its history is too large to move. Delete it or make it private, then move.",
    ]);
    expect(overview.plan).toBeNull();

    const privateLarge = withPreview({
      blockingChats: [
        { chatId: "c-scratch", reason: "too-large", historyBytes: 38_000_000 },
      ],
    });
    const unticked = buildMoveOverview(privateLarge, ANSWERED);
    expect(unticked.blockers).toEqual([]);
    expect(unticked.staysWithYou?.privateAgents[0]?.refusal).toBe(
      "Its history is too large to move (38 MB).",
    );
  });

  it("names the switched-off computer of a never-synced agent, and names no cause for a reason this build does not know", () => {
    const overview = buildMoveOverview(
      withPreview({
        blockingChats: [
          { chatId: "c-pool", reason: "no-synced-copy" },
          { chatId: "c-api", reason: "unknown" },
        ],
      }),
      { ...ANSWERED, offline: { "c-pool": "sync" } },
    );
    expect(overview.blockers).toEqual([
      "Find the p99 regression can't move right now. Try again later.",
      "Compare pool sizes has never been synced. Turn Mac mini on, or leave the agent with you.",
    ]);
  });

  it("tells an agent its computer has not typed, one the destination already holds, and a task with too many agents, each in its own words", () => {
    const overview = buildMoveOverview(
      withPreview({
        refusals: ["TOO_MANY_CHATS"],
        blockingChats: [
          { chatId: "c-pool", reason: "kind-unsettled" },
          { chatId: "c-api", reason: "owner-clash" },
        ],
      }),
      { ...ANSWERED, offline: { "c-pool": "sync" } },
    );
    expect(overview.blockers).toEqual([
      "This task has more than 1,000 agents. A task this large can't be moved yet.",
      "Acme Platform already has Find the p99 regression in this task.",
      "Compare pool sizes hasn't finished syncing from Mac mini. Turn Mac mini on, or leave the agent with you.",
    ]);
  });

  it("tells an agent that already runs on the computer it would move to to pick another computer", () => {
    const overview = buildMoveOverview(
      withPreview({
        blockingChats: [{ chatId: "c-api", reason: "on-target-computer" }],
      }),
      ANSWERED,
    );
    expect(overview.blockers).toEqual([
      "Find the p99 regression already runs on MacBook Pro. Pick another computer.",
    ]);
  });

  it("drops the block of an agent of no stated kind once the person leaves it with them", () => {
    const inputs = withPreview({
      blockingChats: [{ chatId: "c-pool", reason: "kind-unsettled" }],
    });
    const left = buildMoveOverview(inputs, {
      ...ANSWERED,
      offline: { "c-pool": "leave" },
    });
    expect(left.blockers).toEqual([]);
    expect(left.plan?.leaveChatIds).toEqual(["c-pool"]);
  });

  it("does not offer to leave an agent with the person when the computer is a team's, which asks no such question", () => {
    const inputs: MoveInputs = {
      ...withPreview({
        blockingChats: [
          { chatId: "c-pool", reason: "kind-unsettled" },
          { chatId: "c-notes", reason: "no-synced-copy" },
        ],
      }),
      direction: "team-to-person",
      teamName: "Personal",
      viewerUserId: "user-recipient",
      sources: [laptopOk(), { hostId: MINI, label: "Mac mini", state: "off" }],
      chats: INPUTS.chats.map((chat) =>
        chat.chatId === "c-notes" ? { ...chat, hostId: MINI } : chat,
      ),
    };
    const blockers = buildMoveOverview(inputs, ANSWERED).blockers;
    expect(blockers).toContain(
      "Compare pool sizes hasn't finished syncing from Mac mini. Keep Mac mini on, then try again.",
    );
    expect(blockers.join("\n")).not.toContain("leave the agent with you");
  });

  it("blocks when no team computer is on, and names a team that loses access by its environment label", () => {
    const overview = buildMoveOverview(
      {
        ...withPreview({
          losesAccess: [{ kind: "team", environmentId: "env-north" }],
        }),
        targets: [],
        names: new Map([["env-north", "Northwind"]]),
      },
      ANSWERED,
    );
    expect(overview.blockers).toEqual([
      "None of Acme Platform's computers is on. Turn one on, then move.",
    ]);
    expect(overview.noTargetLabel).toBe(
      "None of Acme Platform's computers is on",
    );
    expect(overview.losesAccess).toBe("Northwind");
    expect(overview.draftPlan).toBeNull();
  });
});

describe("buildMoveOverview to Personal with no computer to run it", () => {
  const toPerson = (notInPersonal: ReadonlyArray<string>): MoveInputs => ({
    ...withPreview({}),
    direction: "team-to-person",
    teamName: "Personal",
    targets: [],
    notInPersonal,
  });

  it("speaks of the person's computers, and names one that is on but not in Personal with the step that moves it", () => {
    const off = buildMoveOverview(toPerson([]), ANSWERED);
    expect(off.blockers).toEqual([
      "None of your computers in Personal is on. Turn one on, then move.",
    ]);
    expect(off.noTargetLabel).toBe("None of your computers in Personal is on");
    expect(
      buildMoveOverview(toPerson(["MacBook Pro"]), ANSWERED).blockers,
    ).toEqual([
      "MacBook Pro is on but not in Personal. On that computer, open Settings, go to Getting started and choose Move this computer to Personal. Then move.",
    ]);
  });
});

describe("buildMoveOverview for a team's task", () => {
  const person: MoveInputs = {
    ...withPreview({
      repos: [
        { repo: { owner: "acme", repo: "checkout-api" }, covered: false },
      ],
    }),
    direction: "team-to-person",
    teamName: "Personal",
    environmentId: "env-me",
  };

  it("moves it to the person who accepts, with their own access deciding the code", () => {
    const overview = buildMoveOverview(person, {
      ...INITIAL_MOVE_CHOICES,
      folders: { [NOTES_KEY]: "bring" },
    });
    // A team computer that is off asks nothing: its agent moves from its
    // last synced copy.
    expect(overview.choicesLeft).toBe(0);
    expect(overview.plan?.to).toEqual({ kind: "personal" });
    expect(overview.plan?.cloudCopyChatIds).toEqual(["c-pool"]);
    // The team's GitHub connection says nothing about the person's clone.
    expect(overview.plan?.folders[0]?.bring).toBe(true);
    expect(overview.goesTo).toBe(
      "Personal. You own the task and pay from now on.",
    );
    expect(overview.notes).toContain(
      "Mac mini’s agent moves from its last synced copy.",
    );
    expect(overview.moveLabel).toBe("Move to Personal");
  });

  it("moves a member's computer it cannot reach from its synced copy, and asks the target team's coverage for team to team", () => {
    const teamToTeam: MoveInputs = {
      ...withPreview({
        repos: [
          { repo: { owner: "acme", repo: "checkout-api" }, covered: false },
        ],
      }),
      direction: "team-to-team",
      sources: [
        laptopOk(),
        {
          hostId: "host-dana",
          label: "Dana Whitfield",
          state: "off",
        },
      ],
      chats: [
        ...INPUTS.chats,
        {
          chatId: "c-dana",
          title: "Dana's profiling",
          hostId: "host-dana",
          ownerUserId: "user-me",
          isPrivate: false,
          providerId: null,
          parentChatId: null,
        },
      ],
    };
    const overview = buildMoveOverview(teamToTeam, {
      ...INITIAL_MOVE_CHOICES,
      folders: { [NOTES_KEY]: "bring" },
    });
    expect(overview.plan?.cloudCopyChatIds).toEqual(["c-dana"]);
    expect(overview.plan?.to).toEqual({
      kind: "team",
      environmentId: "env-acme",
    });
    expect(overview.plan?.folders[0]?.bring).toBe(false);
    expect(overview.notes).toEqual(
      expect.arrayContaining([
        "Dana Whitfield’s agent moves from its last synced copy.",
        "Acme Platform's GitHub connection does not include acme/checkout-api. Its agents move without its code.",
      ]),
    );
  });
});

describe("buildMoveOverview details", () => {
  it("moves a ticked private agent with its sub-agents and counts them", () => {
    const inputs: MoveInputs = {
      ...INPUTS,
      chats: [
        ...INPUTS.chats,
        {
          chatId: "c-scratch-child",
          title: "Scratch helper",
          hostId: LAPTOP,
          ownerUserId: "user-me",
          isPrivate: true,
          providerId: null,
          parentChatId: "c-scratch",
        },
      ],
    };
    const unticked = buildMoveOverview(inputs, ANSWERED);
    expect(unticked.staysWithYou?.value).toBe(
      "2 private agents and Compare pool sizes",
    );
    expect(unticked.staysWithYou?.privateAgents).toEqual([
      {
        chatId: "c-scratch",
        title: "Flame graph scratch and its 1 sub-agent",
        ticked: false,
        refusal: null,
      },
    ]);
    const ticked = buildMoveOverview(inputs, {
      ...ANSWERED,
      privateTicked: new Set(["c-scratch"]),
    });
    expect(ticked.comesAlong).toBe("4 agents and their 2 folders");
    expect(ticked.plan?.privateChatIds).toEqual(["c-scratch"]);
  });

  it("names a folder whose unpushed work could not be checked, and keeps the tick for it", () => {
    const inputs = withFolder("/code/checkout-api", {
      unpushedCommits: 0,
      editedFiles: 0,
      newFiles: 0,
      limits: ["not-checked"],
    });
    const overview = buildMoveOverview(inputs, ANSWERED);
    expect(overview.notes).toContain(
      "checkout-api could not be checked for unpushed work.",
    );
    expect(overview.unpushed).toEqual({
      label: "Bring my unpushed work",
      sub: "Anything unpushed in checkout-api. Only build-box-01 can open it. Deleted once applied.",
    });
  });
});

describe("buildMoveOverview trees, as the server decides them by their top agent", () => {
  const sub = (
    chatId: string,
    parentChatId: string,
    isPrivate: boolean,
  ): MoveInputs["chats"][number] => ({
    chatId,
    title: chatId,
    hostId: LAPTOP,
    ownerUserId: "user-me",
    isPrivate,
    providerId: null,
    parentChatId,
  });

  it("moves a member-owned sub-agent that runs on a team computer with its tree, and leaves an agent the team already owns where it is", () => {
    const inputs: MoveInputs = {
      ...INPUTS,
      chats: [
        ...INPUTS.chats,
        { ...sub("c-scratch-box", "c-scratch", true), hostId: "host-box" },
        {
          ...sub("c-team-owned", "c-api", false),
          hostId: "host-box",
          ownerUserId: "env-acme",
        },
      ],
    };
    const overview = buildMoveOverview(inputs, {
      ...ANSWERED,
      privateTicked: new Set(["c-scratch"]),
    });
    // c-api, c-notes, c-scratch and its sub-agent; Compare pool sizes needs a choice.
    expect(overview.comesAlong).toBe("4 agents and their 2 folders");
    expect(overview.notes).toContain(
      "1 agent is already on Acme Platform's computers and stays where it is.",
    );
  });

  it("brings a shared agent's private sub-agent and says the team will see it; keeps an unticked private agent's shared sub-agent", () => {
    const inputs: MoveInputs = {
      ...INPUTS,
      chats: [
        ...INPUTS.chats,
        sub("c-api-private", "c-api", true),
        sub("c-scratch-shared", "c-scratch", false),
      ],
    };
    const overview = buildMoveOverview(inputs, ANSWERED);
    expect(overview.notes).toContain(
      "1 private sub-agent of shared agents comes along. The team will see it.",
    );
    // c-api, its private sub-agent and c-notes; c-scratch's tree stays.
    expect(overview.comesAlong).toBe("3 agents and their 2 folders");
    expect(
      overview.staysWithYou?.privateAgents.map((row) => row.title),
    ).toEqual(["Flame graph scratch and its 1 sub-agent"]);
  });

  it("answers a switched-off computer once per tree, and moves the whole tree from its synced copy", () => {
    const inputs: MoveInputs = {
      ...INPUTS,
      chats: [
        ...INPUTS.chats,
        { ...sub("c-pool-child", "c-pool", false), hostId: "host-mini" },
      ],
    };
    const asked = buildMoveOverview(inputs, INITIAL_MOVE_CHOICES);
    expect(
      asked.choices.filter((row) => row.kind === "offline-agent"),
    ).toHaveLength(1);
    const synced = buildMoveOverview(inputs, {
      ...ANSWERED,
      offline: { "c-pool": "sync" },
    });
    expect(synced.plan?.cloudCopyChatIds).toEqual(["c-pool"]);
    const left = buildMoveOverview(inputs, ANSWERED);
    expect(left.plan?.leaveChatIds).toEqual(["c-pool"]);
    expect(left.comesAlong).toBe("2 agents and their 2 folders");
  });
});

describe("buildMoveOverview folders of a tree moved from its cloud copy", () => {
  it("brings no folder of a tree an off computer's agent puts on the cloud's copy, and says so", () => {
    const inputs: MoveInputs = {
      ...INPUTS,
      chats: [
        ...INPUTS.chats,
        {
          chatId: "c-pool-child",
          title: "Child of the pool agent",
          hostId: LAPTOP,
          ownerUserId: "user-me",
          isPrivate: false,
          providerId: null,
          parentChatId: "c-pool",
        },
      ],
      sources: INPUTS.sources.map((source) =>
        source.state === "ok"
          ? {
              ...source,
              facts: {
                ...source.facts,
                chats: [
                  ...source.facts.chats,
                  {
                    chatId: "c-pool-child",
                    folderPaths: ["/code/checkout-api"],
                  },
                ],
              },
            }
          : source,
      ),
    };
    const overview = buildMoveOverview(inputs, {
      ...ANSWERED,
      offline: { "c-pool": "sync" },
    });
    expect(overview.plan?.cloudCopyChatIds).toEqual(["c-pool"]);
    // c-api and c-notes bring their folders; the pool tree's child on the
    // laptop does not add one to checkout-api's agents.
    expect(overview.comesAlong).toBe("4 agents and their 2 folders");
    expect(
      overview.plan?.folders.find((folder) =>
        folder.folderPath.endsWith("checkout-api"),
      ),
    ).toBeDefined();
    expect(overview.notes).toContain(
      "1 agent moving from a last synced copy comes without its folder.",
    );
  });

  it("offers no folder at all when every agent on the computer belongs to such a tree", () => {
    const inputs: MoveInputs = {
      ...INPUTS,
      chats: [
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
          chatId: "c-api",
          title: "Find the p99 regression",
          hostId: LAPTOP,
          ownerUserId: "user-me",
          isPrivate: false,
          providerId: null,
          parentChatId: "c-pool",
        },
      ],
    };
    const overview = buildMoveOverview(inputs, {
      ...INITIAL_MOVE_CHOICES,
      offline: { "c-pool": "sync" },
    });
    expect(overview.plan?.cloudCopyChatIds).toEqual(["c-pool"]);
    expect(overview.plan?.folders).toEqual([]);
    expect(overview.choicesLeft).toBe(0);
  });
});

describe("buildMoveOverview to Personal: who owns an agent decides what stays", () => {
  it("leaves an agent the recipient owns where it is, wherever its computer is, and moves the others", () => {
    const inputs: MoveInputs = {
      ...INPUTS,
      direction: "team-to-person",
      teamName: "Personal",
      viewerUserId: "user-recipient",
      chats: INPUTS.chats.map((chat) =>
        chat.chatId === "c-api"
          ? { ...chat, ownerUserId: "user-recipient" }
          : chat,
      ),
    };
    const overview = buildMoveOverview(inputs, {
      ...ANSWERED,
      offline: { "c-pool": "sync" },
    });
    expect(overview.plan?.privateChatIds).toEqual([]);
    expect(overview.comesAlong).toBe("2 agents and their 1 folder");
    expect(
      overview.plan?.folders.some((folder) =>
        folder.folderPath.endsWith("checkout-api"),
      ),
    ).toBe(false);
  });
});

describe("buildMoveOverview for agents working in separate copies of one repository", () => {
  type Folder = Extract<
    SourceComputer,
    { state: "ok" }
  >["facts"]["folders"][number];

  /** A copy of `workspacePath` an agent works in, with its unpushed work. */
  function copyOf(
    copy: Pick<Folder, "workspacePath" | "folderPath" | "branch" | "repo">,
    work: { readonly commits: number; readonly files: number },
  ): Folder {
    return {
      ...copy,
      unpushedCommits: work.commits,
      editedFiles: work.files,
      newFiles: 0,
      limits: [],
    };
  }

  /** Two agents, each in its own copy of one repository on the laptop. */
  function twoCopies(
    folders: readonly [Folder, Folder],
    overrides: Partial<MoveInputs>,
  ): MoveInputs {
    return {
      ...INPUTS,
      chats: INPUTS.chats.filter(
        (chat) => chat.chatId === "c-api" || chat.chatId === "c-notes",
      ),
      sources: [
        {
          ...laptopOk(),
          facts: {
            chats: [
              {
                chatId: "c-api",
                folderPaths: [folders[0].folderPath],
              },
              {
                chatId: "c-notes",
                folderPaths: [folders[1].folderPath],
              },
            ],
            folders: [...folders],
          },
        },
      ],
      ...overrides,
    };
  }

  it("moving to a person, keeps a copy of a repository not on GitHub where it is, named as the app names it, and asks nothing", () => {
    const worktree =
      "/home/me/.traycer/worktrees/local__triprepo__65366a9378/main";
    const inputs = twoCopies(
      [
        copyOf(
          {
            workspacePath: "/srv/task-moves/65366a937834d071/tripRepo",
            folderPath: worktree,
            branch: "main",
            repo: null,
          },
          { commits: 2, files: 1 },
        ),
        copyOf(
          {
            workspacePath: "/srv/task-moves/65366a937834d071/tripRepo",
            folderPath:
              "/home/me/.traycer/worktrees/local__triprepo__65366a9378/notes",
            branch: "notes",
            repo: null,
          },
          { commits: 2, files: 0 },
        ),
      ],
      { direction: "team-to-person", teamName: "Personal" },
    );
    if (inputs.preview === null) throw new Error("expected a preview");
    const overview = buildMoveOverview(
      {
        ...inputs,
        preview: {
          ...inputs.preview,
          repos: [],
          foldersNotBrought: inputs.sources.flatMap((source) =>
            source.state === "ok"
              ? source.facts.folders.map((folder) => ({
                  sourceHostId: source.hostId,
                  folderPath: folder.folderPath,
                  reason: "no-remote-to-person" as const,
                }))
              : [],
          ),
        },
      },
      INITIAL_MOVE_CHOICES,
    );
    expect(overview.choices).toEqual([]);
    expect(overview.staysBehind).toEqual([
      "tripRepo stays on MacBook Pro. Only repositories on GitHub come to your computer, so its agents move without its code.",
    ]);
    expect(overview.folders.map((row) => [row.name, row.value])).toEqual([
      ["tripRepo · main", "Without its code"],
      ["tripRepo · notes", "Without its code"],
    ]);
    expect(overview.plan?.folders[0]).toEqual({
      sourceHostId: LAPTOP,
      folderPath: worktree,
      workspacePath: "/srv/task-moves/65366a937834d071/tripRepo",
      repo: null,
      bring: false,
    });
  });

  it("names each copy of a GitHub repository by its branch, asks about the repository once, and counts its commits once", () => {
    const web = { owner: "acme", repo: "web" };
    const covered = withPreview({
      repos: [{ repo: web, covered: true }],
    }).preview;
    const overview = buildMoveOverview(
      twoCopies(
        [
          copyOf(
            {
              workspacePath: "/code/web",
              folderPath: "/code/.worktrees/web-main",
              branch: "main",
              repo: web,
            },
            {
              commits: 3,
              files: 1,
            },
          ),
          copyOf(
            {
              workspacePath: "/code/web",
              folderPath: "/code/.worktrees/web-search",
              branch: "search",
              repo: web,
            },
            {
              commits: 3,
              files: 2,
            },
          ),
        ],
        { preview: covered },
      ),
      INITIAL_MOVE_CHOICES,
    );
    expect(overview.folders.map((row) => row.name)).toEqual([
      "web · main",
      "web · search",
    ]);
    // build-box-01 has no copy of acme/web: one question for the repository.
    expect(overview.choices.map((row) => row.kind)).toEqual(["repo-missing"]);
    expect(overview.unpushed).toBeNull();
    expect(overview.comesAlong).toBe("2 agents");

    const answered = buildMoveOverview(
      twoCopies(
        [
          copyOf(
            {
              workspacePath: "/code/web",
              folderPath: "/code/.worktrees/web-main",
              branch: "main",
              repo: web,
            },
            {
              commits: 3,
              files: 1,
            },
          ),
          copyOf(
            {
              workspacePath: "/code/web",
              folderPath: "/code/.worktrees/web-search",
              branch: "search",
              repo: web,
            },
            {
              commits: 3,
              files: 2,
            },
          ),
        ],
        {
          preview: covered,
          targets: [
            {
              ...INPUTS.targets[0],
              clonePaths: new Map([["acme/web", "/srv/code/web"]]),
            },
          ],
        },
      ),
      INITIAL_MOVE_CHOICES,
    );
    expect(answered.comesAlong).toBe("2 agents and their 1 folder");
    expect(answered.unpushed?.sub).toBe(
      "3 commits and 3 files in web. Only build-box-01 can open it. Deleted once applied.",
    );
    expect(
      answered.plan?.folders.map((folder) => [
        folder.folderPath,
        folder.workspacePath,
      ]),
    ).toEqual([
      ["/code/.worktrees/web-main", "/code/web"],
      ["/code/.worktrees/web-search", "/code/web"],
    ]);
  });

  it("asks once whether a repository not on GitHub should come along, and the answer covers every copy of it", () => {
    const inputs = twoCopies(
      [
        copyOf(
          {
            workspacePath: "/code/notes",
            folderPath: "/code/.worktrees/notes-a",
            branch: "a",
            repo: null,
          },
          {
            commits: 0,
            files: 0,
          },
        ),
        copyOf(
          {
            workspacePath: "/code/notes",
            folderPath: "/code/.worktrees/notes-b",
            branch: "b",
            repo: null,
          },
          {
            commits: 0,
            files: 0,
          },
        ),
      ],
      {},
    );
    const asked = buildMoveOverview(inputs, INITIAL_MOVE_CHOICES);
    const questions = asked.choices.filter((row) => row.kind === "no-remote");
    expect(questions.map((row) => row.question)).toEqual([
      "notes is not on GitHub. Should it come along?",
    ]);
    const answered = buildMoveOverview(inputs, {
      ...INITIAL_MOVE_CHOICES,
      folders: { [questions[0].folderKey]: "bring" },
    });
    expect(answered.choicesLeft).toBe(0);
    expect(answered.plan?.folders.map((folder) => folder.bring)).toEqual([
      true,
      true,
    ]);
    expect(answered.folders.map((row) => row.answerKey)).toEqual([
      questions[0].folderKey,
      questions[0].folderKey,
    ]);
  });

  it("asks a repository's question at the first copy that can be asked, not at one that is not brought", () => {
    const inputs = twoCopies(
      [
        copyOf(
          {
            workspacePath: "/code/notes",
            folderPath: "/code/.worktrees/notes-a",
            branch: "a",
            repo: null,
          },
          { commits: 0, files: 0 },
        ),
        copyOf(
          {
            workspacePath: "/code/notes",
            folderPath: "/code/.worktrees/notes-b",
            branch: "b",
            repo: null,
          },
          { commits: 0, files: 0 },
        ),
      ],
      {},
    );
    if (inputs.preview === null) throw new Error("expected a preview");
    const overview = buildMoveOverview(
      {
        ...inputs,
        preview: {
          ...inputs.preview,
          foldersNotBrought: [
            {
              sourceHostId: LAPTOP,
              folderPath: "/code/.worktrees/notes-a",
              reason: "unknown",
            },
          ],
        },
      },
      INITIAL_MOVE_CHOICES,
    );
    expect(
      overview.choices.flatMap((row) =>
        row.kind === "no-remote" ? [row.question] : [],
      ),
    ).toEqual(["notes is not on GitHub. Should it come along?"]);
    expect(overview.folders.map((row) => row.options.length)).toEqual([0, 2]);
  });

  it("offers no choice on a copy's row once its own unfinished merge left it behind", () => {
    const web = { owner: "acme", repo: "web" };
    const inputs = twoCopies(
      [
        {
          ...copyOf(
            {
              workspacePath: "/code/notes",
              folderPath: "/code/.worktrees/notes-a",
              branch: "a",
              repo: null,
            },
            { commits: 1, files: 1 },
          ),
          limits: ["operation-in-progress"],
        },
        copyOf(
          {
            workspacePath: "/code/web",
            folderPath: "/code/.worktrees/web-b",
            branch: "b",
            repo: web,
          },
          { commits: 0, files: 0 },
        ),
      ],
      {},
    );
    const copyKey = folderKeyOf(LAPTOP, "/code/.worktrees/notes-a");
    const asked = buildMoveOverview(inputs, {
      ...INITIAL_MOVE_CHOICES,
      folders: { [folderKeyOf(LAPTOP, "/code/notes")]: "bring" },
    });
    const busyKey = asked.choices.find(
      (row) => row.kind === "folder-busy",
    )?.folderKey;
    if (busyKey === undefined) throw new Error("expected the busy question");
    const overview = buildMoveOverview(inputs, {
      ...INITIAL_MOVE_CHOICES,
      folders: {
        [folderKeyOf(LAPTOP, "/code/notes")]: "bring",
        [busyKey]: "leave",
      },
    });
    const row = overview.folders.find((each) => each.folderKey === copyKey);
    expect(row).toMatchObject({ value: "Without its code", options: [] });
    expect(overview.plan?.folders[0]?.bring).toBe(false);
  });

  it("keeps a workspace folder's own unfinished-merge answer apart from the repository's answer for its copies", () => {
    const inputs = twoCopies(
      [
        {
          ...copyOf(
            {
              workspacePath: "/code/notes",
              folderPath: "/code/notes",
              branch: "main",
              repo: null,
            },
            { commits: 1, files: 1 },
          ),
          limits: ["operation-in-progress"],
        },
        copyOf(
          {
            workspacePath: "/code/notes",
            folderPath: "/code/.worktrees/notes-b",
            branch: "b",
            repo: null,
          },
          { commits: 0, files: 0 },
        ),
      ],
      {},
    );
    const asked = buildMoveOverview(inputs, {
      ...INITIAL_MOVE_CHOICES,
      folders: { [folderKeyOf(LAPTOP, "/code/notes")]: "bring" },
    });
    const busyKey = asked.choices.find(
      (row) => row.kind === "folder-busy",
    )?.folderKey;
    if (busyKey === undefined) throw new Error("expected the busy question");
    const overview = buildMoveOverview(inputs, {
      ...INITIAL_MOVE_CHOICES,
      folders: {
        [folderKeyOf(LAPTOP, "/code/notes")]: "bring",
        [busyKey]: "leave",
      },
    });
    expect(overview.plan?.folders.map((folder) => folder.bring)).toEqual([
      false,
      true,
    ]);
  });
});
