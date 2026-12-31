import { describe, expect, it } from "vitest";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  boxSandboxOf,
  footerReplacesBox,
  resolveChatSandbox,
  sandboxLineTakesMove,
  sandboxSendRefusal,
  type ChatSandboxState,
  type ChatSandboxViewer,
  type SandboxMovingState,
} from "@/lib/sandboxes/chat-sandbox-state";

const SANDBOX = sandboxSummaryFixture({
  id: "sbx-p1",
  displayName: "e2e-sbx-p1",
});

/** An owner, a team member and a collaborator of the same chat. */
const ROLES: ReadonlyArray<readonly [string, ChatSandboxViewer]> = [
  [
    "owner",
    {
      reachable: false,
      ownedByViewer: true,
      environmentOwned: false,
      startAsked: false,
    },
  ],
  [
    "team member",
    {
      reachable: false,
      ownedByViewer: false,
      environmentOwned: true,
      startAsked: false,
    },
  ],
  [
    "collaborator",
    {
      reachable: false,
      ownedByViewer: false,
      environmentOwned: false,
      startAsked: false,
    },
  ],
];

const PERSONAL = { kind: "personal" } as const;

function roleOf(role: string): ChatSandboxViewer {
  const viewer = ROLES.find(([name]) => name === role)?.[1];
  if (viewer === undefined) throw new Error(`no role ${role}`);
  return viewer;
}

function moving(
  state: SandboxMovingState,
  configuration: Extract<
    ChatSandboxState,
    { readonly kind: "moving" }
  >["configuration"],
): ChatSandboxState {
  return {
    kind: "moving",
    sandbox: { ...SANDBOX, state },
    state,
    configuration,
  };
}

function resting(
  configuration: Extract<
    ChatSandboxState,
    { readonly kind: "resting" }
  >["configuration"],
): ChatSandboxState {
  return {
    kind: "resting",
    sandbox: { ...SANDBOX, state: "stopped" },
    configuration,
  };
}

describe("resolveChatSandbox", () => {
  it("says the final failed-start sentence in the chat slot", () => {
    const sandbox = sandboxSummaryFixture({
      displayName: "build-box",
      state: "failed",
      failureCode: "boot-timeout",
      lastTransitionAt: new Date(2026, 9, 25, 11, 1).getTime(),
    });
    const view = resolveChatSandbox({ kind: "failed", sandbox }, ROLES[0][1]);

    expect(view.line).toMatchObject({
      place: "slot",
      text: "Couldn't start build-box at 11:01 · The sandbox took too long to start. · SBX-0414",
    });
    expect(view.composer).toEqual({ kind: "line" });
  });

  it.each([
    ["creating", "Creating e2e-sbx-p1 · pending"],
    ["destroying", "Destroying e2e-sbx-p1 · pending"],
  ] as const satisfies ReadonlyArray<readonly [SandboxMovingState, string]>)(
    "says a %s sandbox as its row does, in the composer's place, to everybody",
    (state, text) => {
      for (const [, viewer] of ROLES) {
        const view = resolveChatSandbox(moving(state, PERSONAL), viewer);

        expect(view.line).toMatchObject({ place: "slot", text });
        expect(view.composer).toEqual({ kind: "line" });
      }
    },
  );

  it.each([
    ["starting", "Starting e2e-sbx-p1 · pending", "awake"],
    ["resuming", "Resuming e2e-sbx-p1 · pending", "awake"],
    ["suspending", "Suspending e2e-sbx-p1 · pending", "settled"],
    ["stopping", "Stopping e2e-sbx-p1 · pending", "settled"],
  ] as const satisfies ReadonlyArray<
    readonly [SandboxMovingState, string, string]
  >)(
    "keeps the box over a %s sandbox for whoever may wake it, with its row's words under the chat",
    (state, text, until) => {
      for (const role of ["owner", "team member"]) {
        const view = resolveChatSandbox(moving(state, PERSONAL), roleOf(role));

        expect(view.line).toMatchObject({ place: "footer", text });
        expect(view.composer).toMatchObject({
          kind: "waiting",
          sandbox: { configuration: PERSONAL, until },
        });
        expect(footerReplacesBox(view)).toBe(false);
      }
    },
  );

  it.each(["starting", "resuming", "suspending", "stopping"] as const)(
    "says a %s sandbox in the box's place to a viewer, and to anybody before its payer is known",
    (state) => {
      const unwoken = resolveChatSandbox(
        moving(state, PERSONAL),
        roleOf("collaborator"),
      );
      const unpaid = resolveChatSandbox(moving(state, null), roleOf("owner"));

      for (const view of [unwoken, unpaid]) {
        expect(view.line).toMatchObject({ place: "slot" });
        expect(view.composer).toEqual({ kind: "line" });
      }
    },
  );

  it.each([
    ["suspended", "Resuming e2e-sbx-p1 · pending"],
    ["stopped", "Starting e2e-sbx-p1 · pending"],
  ] as const)(
    "says a %s sandbox is on its way once its start is asked, and waits in the box for it to be awake",
    (state, text) => {
      for (const role of ["owner", "team member"]) {
        const view = resolveChatSandbox(
          {
            kind: "resting",
            sandbox: { ...SANDBOX, state },
            configuration: PERSONAL,
          },
          { ...roleOf(role), startAsked: "recent" },
        );

        expect(view.line).toMatchObject({ place: "footer", text });
        expect(view.composer).toMatchObject({
          kind: "waiting",
          sandbox: { configuration: PERSONAL, until: "awake" },
        });
      }
    },
  );

  it.each(["recent", "overdue"] as const)(
    "keeps a frozen sandbox's resting line and wake with a start that is %s",
    (startAsked) => {
      for (const role of ["owner", "team member"]) {
        const view = resolveChatSandbox(
          {
            kind: "resting",
            sandbox: { ...SANDBOX, state: "suspended", frozen: true },
            configuration: PERSONAL,
          },
          { ...roleOf(role), startAsked },
        );

        expect(view.line).toMatchObject({
          place: "footer",
          text: "e2e-sbx-p1 is suspended",
        });
        expect(view.composer.kind).toBe("wake");
      }
    },
  );

  it.each([
    ["owner", { kind: "waiting", sandbox: { until: "awake" } }],
    ["team member", { kind: "waiting", sandbox: { until: "awake" } }],
    ["collaborator", { kind: "ordinary" }],
  ] as const)(
    "gives the %s the resting line back once an asked start is overdue",
    (role, composer) => {
      const view = resolveChatSandbox(
        {
          kind: "resting",
          sandbox: { ...SANDBOX, state: "suspended" },
          configuration: PERSONAL,
        },
        { ...roleOf(role), startAsked: "overdue" },
      );

      expect(view.line).toMatchObject({
        place: "footer",
        text: "e2e-sbx-p1 is suspended",
        state: { kind: "resting" },
      });
      expect(view.composer).toMatchObject(composer);
    },
  );

  it.each([
    ["a viewer who may not wake it", "collaborator", PERSONAL],
    ["an owner whose payer is unknown", "owner", null],
  ] as const)(
    "says an asked start in the box's place to %s, with no new starts",
    (_who, role, configuration) => {
      const view = resolveChatSandbox(resting(configuration), {
        ...roleOf(role),
        startAsked: "recent",
      });

      expect(view.line).toMatchObject({
        place: "slot",
        text: "Starting e2e-sbx-p1 · pending",
        allowsPoolActions: false,
      });
      expect(view.composer).toEqual({ kind: "line" });
    },
  );

  it.each(ROLES)(
    "gives the %s the same unknown line while the host does not answer",
    (_role, viewer) => {
      const view = resolveChatSandbox(
        { kind: "pending", name: "e2e-sbx-p1" },
        viewer,
      );

      expect(view.line).toMatchObject({
        place: "slot",
        text: "e2e-sbx-p1 isn't available — this conversation stays readable.",
      });
      expect(view.composer).toEqual({ kind: "line" });
    },
  );

  it("leaves an unknown state whose host answers, and a person's host, to the surface's own path", () => {
    const answered = { ...ROLES[0][1], reachable: true };

    expect(
      resolveChatSandbox({ kind: "pending", name: "e2e-sbx-p1" }, answered),
    ).toEqual({ line: null, composer: { kind: "ordinary" } });
    expect(resolveChatSandbox({ kind: "none" }, ROLES[0][1])).toEqual({
      line: null,
      composer: { kind: "ordinary" },
    });
  });

  it.each(ROLES)(
    "says a resting sandbox's state alone, with nobody sending, to the %s before its configuration resolves",
    (_role, viewer) => {
      const view = resolveChatSandbox(resting(null), viewer);

      expect(view.line).toMatchObject({
        place: "slot",
        text: "e2e-sbx-p1 is stopped",
      });
      expect(view.composer).toEqual({ kind: "line" });
    },
  );

  it.each([
    ["owner", "wake"],
    ["team member", "wake"],
    ["collaborator", "ordinary"],
  ] as const)(
    "puts a resting sandbox with its configuration in the footer, and gives the %s the %s composer",
    (role, composer) => {
      const view = resolveChatSandbox(resting(PERSONAL), roleOf(role));

      expect(view.line).toMatchObject({
        place: "footer",
        text: "e2e-sbx-p1 is stopped",
      });
      expect(view.composer.kind).toBe(composer);
    },
  );

  it.each([
    ["resuming", "none", "You can send once e2e-sbx-p1 is awake."],
    [
      "suspending",
      "none",
      "e2e-sbx-p1 is suspending. You can send again in a moment.",
    ],
    [
      "stopping",
      "none",
      "e2e-sbx-p1 is stopping. You can send again in a moment.",
    ],
  ] as const)(
    "refuses Send over a %s sandbox, saying when it comes back",
    (state, held, sentence) => {
      const view = resolveChatSandbox(moving(state, PERSONAL), roleOf("owner"));

      expect(sandboxSendRefusal(boxSandboxOf(view), held)).toBe(sentence);
    },
  );

  it.each([
    ["none", null],
    [
      "starting",
      "Your last message is still waiting. See its line in the chat.",
    ],
    [
      "waiting",
      "Your last message is still waiting. See its line in the chat.",
    ],
  ] as const)(
    "over a sleeping sandbox with a held message %s, says %s",
    (held, sentence) => {
      const view = resolveChatSandbox(resting(PERSONAL), roleOf("owner"));

      expect(sandboxSendRefusal(boxSandboxOf(view), held)).toBe(sentence);
    },
  );

  it("refuses nothing where no box stands over a sandbox", () => {
    expect(sandboxSendRefusal(undefined, "waiting")).toBeNull();
  });
});

const unreachable: ChatSandboxState = {
  kind: "unreachable",
  sandbox: SANDBOX,
  configuration: PERSONAL,
  lastSeenAt: null,
};

describe("a sandbox that runs where Traycer can't connect", () => {
  it.each([
    ["owner", "waiting"],
    ["team member", "waiting"],
    ["collaborator", "ordinary"],
  ] as const)("gives the %s a composer that is %s", (role, composer) => {
    const view = resolveChatSandbox(unreachable, roleOf(role));

    expect(view.composer.kind).toBe(composer);
    expect(view.line?.state).toBe(unreachable);
  });
});

describe("sandboxLineTakesMove", () => {
  const connecting = (late: boolean): ChatSandboxState => ({
    kind: "connecting",
    sandbox: SANDBOX,
    configuration: PERSONAL,
    late,
    lastSeenAt: null,
    otherwise: unreachable,
  });

  it.each([
    ["at rest", resting(PERSONAL), true],
    ["running but not connected", unreachable, true],
    ["too long in connecting", connecting(true), true],
    ["still connecting", connecting(false), false],
    ["waking", moving("resuming", PERSONAL), false],
    ["at rest with no box over it", resting(null), false],
  ] as const)("over a sandbox %s", (_case, state, takes) => {
    const { line } = resolveChatSandbox(state, roleOf("owner"));

    expect(sandboxLineTakesMove(line)).toBe(takes);
  });
});
