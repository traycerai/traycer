import { describe, expect, it } from "vitest";
import type {
  EpicCollaboratorView,
  EpicCollaboratorsView,
  EpicTeamCollaboratorView,
} from "@/hooks/epics/use-epic-collaborators-query";
import {
  buildMoveOverview,
  INITIAL_MOVE_CHOICES,
  type MoveInputs,
  namesOf,
  type SourceComputer,
} from "../task-move-facts";
import { buildMoveOverview as overview } from "./task-move-overview-helper";
import { taskMoveReason } from "../task-move-reason";
import { INPUTS, LAPTOP, MINI } from "./task-move-fixtures";

describe("task move facts", () => {
  it("keeps only usable team names that differ from their ids and are not emails", () => {
    const names = namesOf(undefined, [
      { environmentId: "env-id", ownerId: "org-id", label: "org-id" },
      { environmentId: "env-equal", ownerId: "org-equal", label: "env-equal" },
      {
        environmentId: "env-email",
        ownerId: "org-email",
        label: "team@example.com",
      },
      {
        environmentId: "env-named",
        ownerId: "org-named",
        label: "Acme Platform",
      },
    ]);

    expect([...names]).toEqual([["env-named", "Acme Platform"]]);
  });

  const reasonContext = {
    viewerUserId: INPUTS.viewerUserId,
    names: INPUTS.names,
    sourceAdmin: false,
    planHandle: null,
    refusals: [],
    move: null,
    failed: false,
  } as const;
  it.each([
    ["personal-to-team", "env-acme", "owners", "team-admins"],
    ["team-to-person", null, "team-admins", "owners"],
    ["team-to-team", "env-next", "team-admins", "team-admins"],
  ] as const)(
    "%s facts name the destination and its move authority",
    (direction, environmentId, nowCanMove, afterCanMove) => {
      const model = buildMoveOverview(
        {
          ...INPUTS,
          direction,
          chats:
            direction === "personal-to-team"
              ? INPUTS.chats
              : [{ ...INPUTS.chats[2], ownerUserId: "env-source" }],
          teamName: direction === "team-to-person" ? "Personal" : "Next team",
          environmentId: environmentId ?? "user-me",
          targetTeamId: "team-next",
        },
        INITIAL_MOVE_CHOICES,
      );
      expect(
        model.trees.find((tree) => tree.root.chatId === "c-pool")?.fate.kind,
      ).toBe(direction === "personal-to-team" ? "awaiting-choice" : "saved");
      expect(model.now.canMove).toBe(nowCanMove);
      expect(model.after.canMove).toBe(afterCanMove);
      expect(model.draftPlan?.to).toEqual(
        environmentId === null
          ? { kind: "personal" }
          : { kind: "team", environmentId },
      );
    },
  );

  it.each([
    ["checking", "unchecked", "current"],
    ["off", "unchecked", "awaiting-choice"],
    ["outdated", "unchecked", "saved"],
    ["error", "unchecked", "current"],
  ] as const)(
    "reports work and tree fate for source state %s",
    (state, workStatus, fate) => {
      const source: SourceComputer = { hostId: MINI, label: "Mac mini", state };
      const inputs = {
        ...INPUTS,
        chats: INPUTS.chats.filter((chat) => chat.chatId === "c-pool"),
        sources: [source],
      };
      const model = buildMoveOverview(inputs, INITIAL_MOVE_CHOICES);
      expect(model.work).toMatchObject([
        { hostId: MINI, status: workStatus, state },
      ]);
      expect(model.trees[0]?.fate.kind).toBe(fate);
      expect(model.draftPlan?.cloudCopyChatIds).toEqual(
        state === "off" || state === "outdated" ? ["c-pool"] : [],
      );
    },
  );

  it("uses the saved date for an outdated computer and records an offline leave choice", () => {
    const publishedAt = 1_735_689_600_000;
    const inputs: MoveInputs = {
      ...INPUTS,
      chats: INPUTS.chats.map((chat) =>
        chat.chatId === "c-pool" ? { ...chat, publishedAt } : chat,
      ),
      sources: INPUTS.sources.map((source) =>
        source.hostId === MINI
          ? { ...source, state: "outdated" as const }
          : source,
      ),
    };
    const saved = buildMoveOverview(inputs, INITIAL_MOVE_CHOICES).trees.find(
      (tree) => tree.root.chatId === "c-pool",
    );
    expect(saved?.fate).toEqual({ kind: "saved", publishedAt });

    const left = buildMoveOverview(INPUTS, {
      ...INITIAL_MOVE_CHOICES,
      offline: { "c-pool": "leave" },
    });
    expect(
      left.trees.find((tree) => tree.root.chatId === "c-pool")?.fate,
    ).toEqual({
      kind: "stays",
      reason: "choice",
    });
    expect(left.draftPlan?.leaveChatIds).toEqual(["c-pool"]);
  });

  it("records the sandbox payer and the refusal for a target that cannot take the task", () => {
    const preview = INPUTS.preview;
    if (preview === null) throw new Error("expected fixture preview");
    const facts = buildMoveOverview(
      {
        ...INPUTS,
        direction: "team-to-person",
        teamName: "Personal",
        targets: [
          { ...INPUTS.targets[0], sandbox: true, sandboxState: "suspended" },
        ],
        preview: { ...preview, refusals: ["TARGET_HOST_INVALID"] },
      },
      INITIAL_MOVE_CHOICES,
    );
    expect(facts.credits).toBe("personal");
    expect(facts.ready).toEqual({
      plan: null,
      missing: [{ kind: "refusal", code: "TARGET_HOST_INVALID" }],
    });
  });

  it("keeps preview blockers on the affected tree and in readiness", () => {
    const preview = INPUTS.preview;
    if (preview === null) throw new Error("expected fixture preview");
    const model = buildMoveOverview(
      {
        ...INPUTS,
        preview: {
          ...preview,
          blockingChats: [{ chatId: "c-pool", reason: "no-synced-copy" }],
          bindingImpacts: [
            {
              chatId: "c-pool",
              provider: "slack",
              scopeLabel: "#alerts",
              outcome: "may_pause",
              canConnectToPrevent: true,
            },
          ],
        },
      },
      INITIAL_MOVE_CHOICES,
    );
    const tree = model.trees.find((row) => row.root.chatId === "c-pool");
    expect(tree?.fate).toEqual({
      kind: "stays",
      reason: "no-synced-copy",
      requested: "saved",
    });
    expect(model.setupSnapshot.movingBots.map((bot) => bot.chatId)).toEqual([
      "c-api",
      "c-notes",
    ]);
    expect(
      model.previewSetup.slackImpacts.map((row) => row.bot.chatId),
    ).toEqual(["c-pool"]);
    expect(model.setup.slackImpacts).toEqual([]);
    expect(tree?.offline?.disabledBy?.reason).toBe("no-synced-copy");
    expect(model.ready).toMatchObject({
      plan: null,
      missing: [{ kind: "choice", root: { chatId: "c-pool" } }],
    });
  });

  it("counts private descendants on their shared tree and keeps a private root unticked", () => {
    const model = buildMoveOverview(
      {
        ...INPUTS,
        chats: INPUTS.chats.map((chat) =>
          chat.chatId === "c-notes"
            ? {
                ...chat,
                chatId: "c-worker",
                isPrivate: true,
                parentChatId: "C-API",
              }
            : chat,
        ),
      },
      INITIAL_MOVE_CHOICES,
    );
    expect(
      model.trees.find((tree) => tree.root.chatId === "c-api"),
    ).toMatchObject({
      privateChildren: 1,
      members: [{ chatId: "c-api" }, { chatId: "c-worker" }],
    });
    expect(
      model.trees.find((tree) => tree.root.chatId === "c-scratch"),
    ).toMatchObject({
      fate: { kind: "stays", reason: "private" },
    });
    expect(model.draftPlan?.privateChatIds).toEqual([]);
  });

  it("reports overlapping team membership when known and preserves unknown roster state", () => {
    const preview = INPUTS.preview;
    if (preview === null) throw new Error("expected fixture preview");
    const person = (
      userId: string,
      displayName: string,
    ): EpicCollaboratorView => ({
      key: userId,
      userId,
      displayName,
      email: `${userId}@example.test`,
      handle: userId,
      avatarUrl: null,
      role: "editor",
      accessSource: "team",
      teamId: null,
      teamName: null,
    });
    const team = (
      teamId: string,
      teamName: string,
      members: ReadonlyArray<EpicCollaboratorView>,
    ): EpicTeamCollaboratorView => ({
      key: teamId,
      teamId,
      teamName,
      role: "owner",
      members,
      teamMembersAvailable: true,
    });
    const collaborators: EpicCollaboratorsView = {
      directUsers: [],
      ownerTeam: team("team-old", "Old team", [
        person("user-shared", "Sam"),
        person("user-old", "Ollie"),
      ]),
      teams: [
        team("team-next", "Next team", [
          person("user-shared", "Sam"),
          person("user-new", "Nia"),
        ]),
      ],
      flatRows: [],
    };
    const inputs: MoveInputs = {
      ...INPUTS,
      direction: "team-to-team",
      teamName: "Next team",
      targetTeamId: "team-next",
      collaborators,
    };
    const facts = buildMoveOverview(inputs, INITIAL_MOVE_CHOICES);
    expect(facts.now.owners).toMatchObject([
      { kind: "team", name: "Old team" },
    ]);
    expect(facts.after.readers).toMatchObject([
      { kind: "team", members: [{ name: "Sam" }, { name: "Nia" }] },
    ]);
    expect(facts.access.inBothTeams).toEqual([
      { kind: "person", userId: "user-shared", name: "Sam" },
    ]);
    const unresolvedMember = {
      ...collaborators,
      teams: [
        team("team-next", "Next team", [
          person("user-shared", "Sam"),
          { ...person("id-new", "New"), userId: null },
        ]),
      ],
    };
    expect(
      buildMoveOverview(
        { ...inputs, collaborators: unresolvedMember },
        INITIAL_MOVE_CHOICES,
      ).access.inBothTeams,
    ).toBeNull();
    const unavailable = buildMoveOverview(
      {
        ...inputs,
        collaborators: {
          ...collaborators,
          teams: [{ ...collaborators.teams[0], teamMembersAvailable: false }],
        },
      },
      INITIAL_MOVE_CHOICES,
    );
    expect(unavailable.access.inBothTeams).toBeNull();

    const directUsers = [
      person("id-rae", "Rae"),
      person("id-jules", "Jules"),
      person("id-raw", "id-raw"),
    ].map((user) => ({
      ...user,
      role: "owner" as const,
      accessSource: "direct-user" as const,
    }));
    const personal = { ...collaborators, ownerTeam: null, directUsers };
    const names = namesOf(personal, []);
    expect(names.has("id-raw")).toBe(false);
    const fromPeople = buildMoveOverview(
      { ...INPUTS, collaborators: personal, names },
      INITIAL_MOVE_CHOICES,
    );
    expect(fromPeople.now.owners?.map((owner) => owner.name)).toEqual([
      "Rae",
      "Jules",
      null,
    ]);
    const coOwnerFacts = buildMoveOverview(
      {
        ...INPUTS,
        collaborators: { ...personal, teams: [] },
        names: new Map([...INPUTS.names, ["id-jules", "Jules"]]),
        preview: {
          ...preview,
          losesAccess: [{ kind: "person", userId: "id-jules" }],
        },
      },
      INITIAL_MOVE_CHOICES,
    );
    expect(
      taskMoveReason(coOwnerFacts, {
        ...reasonContext,
        names: new Map([...INPUTS.names, ["id-jules", "Jules"]]),
        refusals: ["CO_OWNER_OUTSIDE_TEAM"],
        targetAdmins: ["Bea"],
        targetAdmin: false,
        sharingReachable: false,
      }),
    ).toMatchObject({ title: "Jules isn’t in Acme Platform" });
  });

  it("uses an owner's display name and never their raw ID", () => {
    const facts = buildMoveOverview(
      {
        ...INPUTS,
        chats: [INPUTS.chats[0], { ...INPUTS.chats[1], ownerUserId: "id-raw" }],
        names: new Map([
          ["user-me", "Mira"],
          ["id-raw", "id-raw"],
        ]),
      },
      INITIAL_MOVE_CHOICES,
    );
    expect(facts.trees.map((tree) => tree.ownerName)).toEqual(["Mira", null]);
  });

  it.each(["shared", "private", "hidden"] as const)(
    "blocks a clash with a %s twin even after Leave",
    (twin) => {
      const root = { ...INPUTS.chats[2], ownerUserId: "user-other" };
      const duplicate = {
        ...root,
        hostId: LAPTOP,
        ownerUserId: INPUTS.viewerUserId,
        isPrivate: twin === "private",
        title: twin === "shared" ? "Different title" : root.title,
      };
      const clash = { chatId: root.chatId, reason: "owner-clash" as const };
      const inputs: MoveInputs = {
        ...INPUTS,
        chats: twin === "hidden" ? [root] : [root, duplicate],
        preview: {
          refusals: [],
          losesAccess: [],
          blockingChats: [clash, clash],
          stayingChats: 2,
          bindingImpacts: [],
        },
      };
      const choices = {
        ...INITIAL_MOVE_CHOICES,
        privateTicked: new Set(twin === "private" ? [duplicate.chatId] : []),
      };
      const leave = {
        ...choices,
        offline: { [root.chatId]: "leave" as const },
      };
      const left = buildMoveOverview(inputs, leave);
      expect(left.draftPlan).toMatchObject({
        leaveChatIds: [root.chatId],
        cloudCopyChatIds: [],
        privateChatIds: [],
      });
      expect(left.setupSnapshot.movingBots).toEqual([]);
      expect(left.ready).toMatchObject({
        plan: null,
        missing: [{ kind: "owner-clash", chatId: root.chatId }],
      });
      expect(left.otherPrivateChats).toBeNull();
      const adapter = overview(inputs, leave);
      expect(adapter.bots.countLine).toBe("0 bots");
      expect(adapter.bots.extraNotes).toEqual([]);
      expect(taskMoveReason(left, reasonContext)).toMatchObject({
        ways: [{ action: { label: "Take it back", chatId: root.chatId } }],
      });
      if (twin === "hidden") return;
      const synced = buildMoveOverview(inputs, {
        ...choices,
        offline: { [root.chatId]: "sync" },
      });
      expect(synced.trees.map((tree) => tree.fate.kind)).toEqual([
        "saved",
        "saved",
      ]);
      expect(synced.draftPlan).toMatchObject({
        cloudCopyChatIds: [root.chatId, root.chatId],
        privateChatIds: twin === "private" ? [root.chatId, root.chatId] : [],
        leaveChatIds: [],
      });
      expect(synced.ready.missing).toMatchObject([
        { kind: "owner-clash", chatId: root.chatId },
      ]);
    },
  );

  it("keeps a private title email and a member fallback out of bot and computer names", () => {
    const bot = { ...INPUTS.chats[3], title: "bot@example.test" };
    const inputs = {
      ...INPUTS,
      chats: [bot],
      sources: [
        { hostId: bot.hostId, state: "off" as const, label: "A member" },
      ],
      preview: {
        refusals: [],
        blockingChats: [
          {
            chatId: bot.chatId,
            reason: "too-large" as const,
            historyBytes: 214000000,
          },
        ],
        losesAccess: [],
        stayingChats: 1,
        bindingImpacts: [],
      },
    };
    const facts = buildMoveOverview(inputs, INITIAL_MOVE_CHOICES);
    expect(facts.now.computers[0].label).toBeNull();
    const row = overview(inputs, INITIAL_MOVE_CHOICES).privateSection
      ?.privateBots[0];
    expect(row?.refusal).toContain("too large");
    expect(JSON.stringify(row)).not.toContain(bot.title);
  });

  it("matches lowercase choice and blocker IDs while keeping the original chat ID", () => {
    const root = { ...INPUTS.chats[2], chatId: "CHAT-TWIN" };
    const inputs: MoveInputs = {
      ...INPUTS,
      chats: [root],
      preview: {
        refusals: [],
        losesAccess: [],
        blockingChats: [{ chatId: "chat-twin", reason: "owner-clash" }],
        stayingChats: 1,
        bindingImpacts: [],
      },
    };
    const choices = {
      ...INITIAL_MOVE_CHOICES,
      offline: { "chat-twin": "leave" as const },
    };
    const model = buildMoveOverview(inputs, choices);
    expect(model.draftPlan?.leaveChatIds).toEqual(["CHAT-TWIN"]);
    expect(taskMoveReason(model, reasonContext)).toMatchObject({
      ways: [
        { title: "Take that choice back", action: { label: "Take it back" } },
      ],
    });
  });

  it("keeps an unmatched blocker ID from producing a move plan", () => {
    const preview = INPUTS.preview;
    if (preview === null) throw new Error("expected fixture preview");
    const facts = buildMoveOverview(
      {
        ...INPUTS,
        preview: {
          ...preview,
          blockingChats: [{ chatId: "missing-chat", reason: "unknown" }],
        },
      },
      INITIAL_MOVE_CHOICES,
    );
    expect(facts.ready.plan).toBeNull();
    expect(taskMoveReason(facts, reasonContext)).toMatchObject({
      code: "check-failed",
    });
  });

  it.each([false, true])(
    "blocks a private clash only if selected (ticked %s)",
    (ticked) => {
      const shared = INPUTS.chats[0];
      const privateRoot = INPUTS.chats[3];
      const inputs: MoveInputs = {
        ...INPUTS,
        chats: [shared, privateRoot],
        preview: {
          refusals: [],
          losesAccess: [],
          blockingChats: [
            { chatId: privateRoot.chatId, reason: "owner-clash" },
          ],
          stayingChats: ticked ? 0 : 3,
          bindingImpacts: [],
        },
      };
      const adapter = overview(inputs, {
        ...INITIAL_MOVE_CHOICES,
        privateTicked: new Set(ticked ? [privateRoot.chatId] : []),
      });
      if (ticked) {
        expect(adapter.plan).toBeNull();
        expect(adapter.privateSection?.privateBots[0]).toMatchObject({
          ticked: true,
          refusal: `${privateRoot.title} can’t move because its identity is already in use.`,
        });
      } else {
        expect(adapter.plan?.privateChatIds).toEqual([]);
        expect(adapter.setupSnapshot.movingBots).toMatchObject([
          { chatId: shared.chatId },
        ]);
        expect(adapter.privateSection?.privateBots[0]?.refusal).toBe(
          `${privateRoot.title} can’t move because its identity is already in use.`,
        );
        expect(adapter.bots.extraNotes).toContain(
          "2 private bots of other people stay with them.",
        );
      }
    },
  );

  it("keeps an outdated source identity clash held before any choice", () => {
    const root = INPUTS.chats[2];
    const inputs: MoveInputs = {
      ...INPUTS,
      chats: [root],
      sources: [{ hostId: MINI, label: "Mac mini", state: "outdated" }],
      preview: {
        refusals: [],
        losesAccess: [],
        blockingChats: [{ chatId: root.chatId, reason: "owner-clash" }],
        stayingChats: 0,
        bindingImpacts: [],
      },
    };
    const adapter = overview(inputs, INITIAL_MOVE_CHOICES);
    expect(adapter.draftPlan?.cloudCopyChatIds).toEqual([root.chatId]);
    expect(adapter.choicesLeft).toBe(0);
    expect(adapter.plan).toBeNull();
    expect(
      taskMoveReason(
        buildMoveOverview(inputs, INITIAL_MOVE_CHOICES),
        reasonContext,
      ),
    ).toMatchObject({ title: `${root.title} can’t move` });
  });

  it("uses the oldest saved date across the tree while the dialog shows the root date", () => {
    const root = { ...INPUTS.chats[0], publishedAt: 300 };
    const member = {
      ...INPUTS.chats[2],
      parentChatId: root.chatId,
      publishedAt: 100,
    };
    const inputs = { ...INPUTS, chats: [root, member] };
    const choices = {
      ...INITIAL_MOVE_CHOICES,
      offline: { [root.chatId]: "sync" as const },
    };
    expect(buildMoveOverview(inputs, choices).trees[0]?.fate).toEqual({
      kind: "saved",
      publishedAt: 100,
    });
    expect(overview(inputs, choices).bots.offlineChoices[0]?.publishedAt).toBe(
      300,
    );
    const unknownDate = {
      ...inputs,
      chats: [{ ...root, publishedAt: null }, member],
    };
    expect(buildMoveOverview(unknownDate, choices).trees[0]?.fate).toEqual({
      kind: "saved",
      publishedAt: null,
    });
  });

  it("keeps an unasked computer unchecked without an offline warning", () => {
    const inputs = { ...INPUTS, chats: [INPUTS.chats[0]], sources: [] };
    expect(buildMoveOverview(inputs, INITIAL_MOVE_CHOICES).work).toMatchObject([
      { hostId: LAPTOP, state: "unasked", status: "unchecked" },
    ]);
    expect(overview(inputs, INITIAL_MOVE_CHOICES).localGit).toBeNull();
  });

  it.each(["missing chat", "missing folder", "truncated"])(
    "keeps incomplete Git results unchecked (%s)",
    (gap) => {
      const laptop = INPUTS.sources[0];
      if (laptop.state !== "ok")
        throw new Error("expected laptop source facts");
      const facts = {
        chats: gap === "missing chat" ? [] : [laptop.facts.chats[1]],
        folders: gap === "missing folder" ? [] : [laptop.facts.folders[1]],
        truncated: gap === "truncated",
      };
      const inputs = {
        ...INPUTS,
        chats: [INPUTS.chats[1]],
        sources: [{ ...laptop, facts }],
      };
      expect(
        buildMoveOverview(inputs, INITIAL_MOVE_CHOICES).work[0]?.status,
      ).toBe("unchecked");
    },
  );

  it("orders Git warnings by the first moving reference to each folder", () => {
    const laptop = INPUTS.sources[0];
    if (laptop.state !== "ok") throw new Error("expected laptop source facts");
    const [api, notes, scratch] = laptop.facts.chats;
    const facts = {
      ...laptop.facts,
      chats: [scratch, notes, api],
      folders: laptop.facts.folders.map((folder) => ({
        ...folder,
        uncommittedFiles: 1,
      })),
    };
    const adapter = overview(
      { ...INPUTS, sources: [{ ...laptop, facts }] },
      INITIAL_MOVE_CHOICES,
    );
    expect(
      adapter.localGit?.dirtyWorkspaces.map((workspace) => workspace.name),
    ).toEqual(["latency-notes", "checkout-api"]);
  });

  it.each(["NOT_OWNER", "ADMIN_REQUIRED"] as const)(
    "treats %s preview placeholders as unknown",
    (code) => {
      const preview = {
        refusals: [code],
        losesAccess: [],
        blockingChats: [],
        stayingChats: 0,
        bindingImpacts: [],
      };
      const facts = buildMoveOverview(
        { ...INPUTS, preview },
        INITIAL_MOVE_CHOICES,
      );
      expect(facts.access).toMatchObject({
        losses: null,
        shareLinkStops: null,
      });
      expect(facts.otherPrivateChats).toBeNull();
    },
  );

  it("preserves a private tick after its root becomes shared", () => {
    const shared = { ...INPUTS.chats[3], isPrivate: false };
    const facts = buildMoveOverview(
      { ...INPUTS, chats: [shared] },
      { ...INITIAL_MOVE_CHOICES, privateTicked: new Set([shared.chatId]) },
    );
    expect(facts.ready.plan?.privateChatIds).toEqual([shared.chatId]);
  });

  it("filters blocked and unanswered trees out of missing accounts but keeps the preview warning", () => {
    const preview = INPUTS.preview;
    if (preview === null) throw new Error("expected preview");
    const [blocked, moving, waiting] = INPUTS.chats.map((chat) => ({
      ...chat,
      providerId: "openai",
    }));
    const inputs: MoveInputs = {
      ...INPUTS,
      chats: [blocked, moving, waiting],
      targets: [{ ...INPUTS.targets[0], providerIds: new Set() }],
      preview: {
        ...preview,
        blockingChats: [
          { chatId: blocked.chatId, reason: "too-large", historyBytes: 1 },
        ],
      },
    };
    expect(
      buildMoveOverview(inputs, INITIAL_MOVE_CHOICES).missingAccounts,
    ).toEqual([moving]);
    const notes = overview(inputs, INITIAL_MOVE_CHOICES).bots.extraNotes.join(
      " ",
    );
    expect(notes).toContain(blocked.title);
    expect(notes).toContain(waiting.title);
    expect(notes).toContain("will ask for a model");
  });

  it.each(["dirty", "clean", "unchecked"] as const)(
    "reports %s Git work for an inspected source",
    (expected) => {
      const laptop = INPUTS.sources[0];
      if (laptop.state !== "ok")
        throw new Error("expected laptop source facts");
      const facts = {
        ...laptop.facts,
        folders: laptop.facts.folders.map((folder) => ({
          ...folder,
          uncommittedFiles: expected === "dirty" ? folder.uncommittedFiles : 0,
          unpushedCommits: expected === "dirty" ? folder.unpushedCommits : 0,
          checkFailed: expected === "unchecked" || folder.checkFailed,
        })),
      };
      const model = buildMoveOverview(
        {
          ...INPUTS,
          sources: [{ ...laptop, facts }],
        },
        INITIAL_MOVE_CHOICES,
      );
      expect(model.work.find((work) => work.hostId === LAPTOP)?.status).toBe(
        expected,
      );
    },
  );

  it("limits the plan and setup snapshot to moving trees after private and leave choices", () => {
    const model = buildMoveOverview(INPUTS, {
      ...INITIAL_MOVE_CHOICES,
      privateTicked: new Set(["c-scratch"]),
      offline: { "c-pool": "leave" },
    });
    expect(model.ready.plan).toMatchObject({
      privateChatIds: ["c-scratch"],
      leaveChatIds: ["c-pool"],
    });
    expect(model.setupSnapshot.movingBots.map((bot) => bot.chatId)).toEqual([
      "c-api",
      "c-notes",
      "c-scratch",
    ]);
    expect(model.setup.secrets.map((secret) => secret.key)).toEqual([
      "STRIPE_KEY",
      "PRIVATE_KEY",
    ]);
  });

  it("keeps a tree already owned by the destination on its computer", () => {
    const sourceChat = INPUTS.chats[0];
    const atTarget = buildMoveOverview(
      {
        ...INPUTS,
        chats: [{ ...sourceChat, ownerUserId: "env-acme" }],
      },
      INITIAL_MOVE_CHOICES,
    );
    expect(atTarget.trees[0]).toMatchObject({
      fate: { kind: "already-at-target" },
    });
    expect(atTarget.after.computers).toEqual([
      { hostId: LAPTOP, label: "MacBook Pro" },
    ]);
    expect(atTarget.setupSnapshot.movingBots).toEqual([]);
  });

  it("distinguishes a known loss from an unavailable preview or page inventory", () => {
    const unknown = buildMoveOverview(
      { ...INPUTS, preview: null, collaborators: undefined },
      INITIAL_MOVE_CHOICES,
    );
    expect(unknown.now.owners).toBeNull();
    expect(unknown.now.readers).toBeNull();
    expect(unknown.access).toMatchObject({
      losses: null,
      shareLinkStops: null,
      sharedPagesStop: null,
      inBothTeams: null,
    });
    expect(
      buildMoveOverview(INPUTS, INITIAL_MOVE_CHOICES).access,
    ).toMatchObject({
      losses: [{ kind: "person", userId: "user-priya", name: "Priya Shah" }],
      shareLinkStops: true,
      sharedPagesStop: null,
    });
  });
});
