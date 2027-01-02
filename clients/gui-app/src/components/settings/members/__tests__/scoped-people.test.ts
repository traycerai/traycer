import { describe, expect, it } from "vitest";
import type {
  EnvironmentInviteOptions,
  RosterChange,
  RosterPreview,
} from "@traycer/protocol/environment/environment-operations";
import { invitationChoices, rosterConfirmation } from "../people-intent";

const TEAM_ID = "team-acme";
const PERSON_ID = "person-editor";
const SEAT_ID = "seat-editor";
const ENV_DEFAULT = "env_00000000000000000000000001";
const ENV_PRODUCTION = "env_00000000000000000000000002";

const actor = { personId: PERSON_ID, seatId: SEAT_ID, actingAs: ENV_DEFAULT };

function destination(environmentId: string) {
  return {
    owner: { kind: "team" as const, teamId: TEAM_ID },
    environmentId,
    generation: "3",
    directoryRevision: "8",
    rosterRevision: "4",
    audienceRevision: "2",
    accessRevision: "9",
  };
}

const DEFAULT = destination(ENV_DEFAULT);
const PRODUCTION = destination(ENV_PRODUCTION);

const OPTIONS: EnvironmentInviteOptions = {
  teamId: TEAM_ID,
  directoryRevision: "8",
  options: [
    { destination: DEFAULT, name: "Default", automatic: true, editable: false },
    {
      destination: PRODUCTION,
      name: "Production",
      automatic: false,
      editable: true,
    },
  ],
};

function change(kind: "leave" | "role"): RosterChange {
  const base = {
    operationId: "roster-operation",
    fingerprint: "roster-payload",
    actor,
    target: {
      owner: DEFAULT.owner,
      environmentId: DEFAULT.environmentId,
      generation: DEFAULT.generation,
      directoryRevision: DEFAULT.directoryRevision,
      rosterRevision: DEFAULT.rosterRevision,
      audienceRevision: DEFAULT.audienceRevision,
      accessRevision: DEFAULT.accessRevision,
    },
  };
  return kind === "leave"
    ? { ...base, kind: "leave" }
    : { ...base, kind: "role", seatId: SEAT_ID, role: "viewer" };
}

function preview(overrides: Partial<RosterPreview>): RosterPreview {
  return {
    operation: {
      operationId: "roster-operation",
      fingerprint: "roster-payload",
      actor,
      target: {
        owner: DEFAULT.owner,
        environmentId: DEFAULT.environmentId,
        generation: DEFAULT.generation,
        directoryRevision: DEFAULT.directoryRevision,
        rosterRevision: DEFAULT.rosterRevision,
        audienceRevision: DEFAULT.audienceRevision,
        accessRevision: DEFAULT.accessRevision,
      },
    },
    audience: "chosen",
    members: [
      {
        name: "Asha",
        seatId: SEAT_ID,
        memberId: PERSON_ID,
        teamRole: "editor",
        role: "editor",
        provenance: "explicit",
      },
    ],
    peopleCount: 1,
    computerCount: 0,
    roleCounts: { Editor: 1 },
    futureSeats: false,
    previewRef: "preview-current",
    lastEditorConfirmationRequired: true,
    joiningRoleCounts: {},
    changedSeatIds: [SEAT_ID],
    affectedInviteIds: [],
    capabilities: ["managePeople"],
    ...overrides,
  };
}

describe("scoped people intent", () => {
  it("omits a locked automatic Default even if a prior selection still exists", () => {
    const choices = invitationChoices(
      OPTIONS,
      "editor",
      new Map<string, "Editor" | "Viewer">([[ENV_DEFAULT, "Viewer"]]),
      ENV_DEFAULT,
    );
    expect(choices).toEqual([]);
  });

  it.each([
    ["admin", "editor"],
    ["editor", "editor"],
    ["viewer", "viewer"],
  ] as const)(
    "uses the %s team role for editable automatic choices",
    (teamRole, role) => {
      const choices = invitationChoices(
        {
          ...OPTIONS,
          options: OPTIONS.options.map((option) => ({
            ...option,
            editable: true,
          })),
        },
        teamRole,
        new Map(),
        ENV_DEFAULT,
      );
      expect(choices).toEqual([
        {
          destination: DEFAULT,
          intent: "automatic",
          role,
          lockedDefault: true,
        },
      ]);
    },
  );

  it("lets an editable automatic destination take an explicit role and adds editable chosen destinations", () => {
    const options: EnvironmentInviteOptions = {
      ...OPTIONS,
      options: OPTIONS.options.map((option) => ({
        ...option,
        editable: true,
      })),
    };
    const choices = invitationChoices(
      options,
      "editor",
      new Map<string, "Editor" | "Viewer">([
        [ENV_DEFAULT, "Viewer"],
        [ENV_PRODUCTION, "Editor"],
      ]),
      ENV_DEFAULT,
    );

    expect(choices).toEqual([
      {
        destination: DEFAULT,
        intent: "explicit",
        role: "viewer",
        lockedDefault: true,
      },
      {
        destination: PRODUCTION,
        intent: "explicit",
        role: "editor",
        lockedDefault: false,
      },
    ]);
  });

  it("locks only the automatic Default for Everyone invitations", () => {
    const options: EnvironmentInviteOptions = {
      ...OPTIONS,
      options: OPTIONS.options.map((option) => ({
        ...option,
        automatic: true,
        editable: true,
      })),
    };
    const choices = invitationChoices(
      options,
      "editor",
      new Map<string, "Editor" | "Viewer">(),
      ENV_DEFAULT,
    );

    expect(
      choices.map(({ destination, lockedDefault }) => [
        destination.environmentId,
        lockedDefault,
      ]),
    ).toEqual([
      [ENV_DEFAULT, true],
      [ENV_PRODUCTION, false],
    ]);
  });

  it("does not add a noneditable nonautomatic environment", () => {
    const options: EnvironmentInviteOptions = {
      ...OPTIONS,
      options: OPTIONS.options.map((option) => ({
        ...option,
        automatic: false,
      })),
    };
    expect(
      invitationChoices(
        options,
        "editor",
        new Map<string, "Editor" | "Viewer">([[ENV_PRODUCTION, "Editor"]]),
        ENV_DEFAULT,
      ),
    ).toEqual([
      {
        destination: PRODUCTION,
        intent: "explicit",
        role: "editor",
        lockedDefault: false,
      },
    ]);
  });

  it("requires a matching last-editor preview and explicit confirmation for self leave", () => {
    const selfLeave = change("leave");
    const current = preview({});
    expect(rosterConfirmation(selfLeave, current, true)).toEqual({
      change: selfLeave,
      previewRef: current.previewRef,
      lastEditorConfirmed: true,
    });
    expect(() => rosterConfirmation(selfLeave, current, false)).toThrow();
  });

  it("rejects stale preview references, operation identity, actor and target revisions", () => {
    const selfLeave = change("leave");
    const current = preview({});
    const hostile: ReadonlyArray<RosterPreview> = [
      preview({ previewRef: "" }),
      preview({
        operation: { ...current.operation, operationId: "other-operation" },
      }),
      preview({
        operation: {
          ...current.operation,
          actor: { ...actor, personId: "other-person" },
        },
      }),
      preview({
        operation: {
          ...current.operation,
          target: { ...current.operation.target, rosterRevision: "5" },
        },
      }),
    ];

    for (const stale of hostile)
      expect(() => rosterConfirmation(selfLeave, stale, true)).toThrow();
  });

  it("refuses a role change if the preview no longer grants management", () => {
    expect(() =>
      rosterConfirmation(
        change("role"),
        preview({ capabilities: ["readPeople"] }),
        true,
      ),
    ).toThrow();
  });

  it("does not demand last-editor confirmation when the preview says another editor remains", () => {
    const selfDemotion = change("role");
    const noLongerLast = preview({
      lastEditorConfirmationRequired: false,
      roleCounts: { Editor: 2 },
    });

    expect(rosterConfirmation(selfDemotion, noLongerLast, false)).toMatchObject(
      {
        change: selfDemotion,
        previewRef: "preview-current",
        lastEditorConfirmed: false,
      },
    );
  });
});
