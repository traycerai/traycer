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
import { INPUTS, LAPTOP, MINI } from "./task-move-fixtures";

describe("task move facts", () => {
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

    const directUsers = ["Rae", "Jules"].map((name) => ({
      ...person(name, name),
      role: "owner" as const,
      accessSource: "direct-user" as const,
    }));
    const personal = { ...collaborators, ownerTeam: null, directUsers };
    const fromPeople = buildMoveOverview(
      { ...INPUTS, collaborators: personal, names: namesOf(personal, []) },
      INITIAL_MOVE_CHOICES,
    );
    expect(fromPeople.now.owners?.map((owner) => owner.name)).toEqual([
      "Rae",
      "Jules",
    ]);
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
