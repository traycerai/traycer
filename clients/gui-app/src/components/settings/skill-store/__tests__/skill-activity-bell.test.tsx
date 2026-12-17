import "../../../../../__tests__/test-browser-apis";
import { useRef, type ReactNode } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { Toaster } from "sonner";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type {
  EnvironmentDescriptor,
  EnvironmentListResponseV11,
} from "@traycer/protocol/host/environment/contracts";
import { MobileNotificationsButton } from "@/components/notifications/mobile-notifications-button";
import { NotificationsPopover } from "@/components/notifications/notifications-popover";
import {
  mountTeamPage,
  poolSource,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { SkillsSettingsPage } from "@/components/settings/skill-store/skills-settings-page";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { useSkillChangeLinesStore } from "@/stores/notifications/skill-change-lines-store";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import { useSettingsOpenIntentStore } from "@/stores/tabs/settings-open-intent-store";
import { BellReader } from "./bell-reader";
import {
  EVERYWHERE,
  PERSONAL_OWNER,
  PERSONAL_PICK,
  TEAM_OWNER,
  TEAM_PICK,
  skillOn,
  withWaiting,
} from "./skill-list-world";
import {
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  activityChange,
  activitySkill,
  byBot,
  byPerson,
  minutesAgo,
  signInAsPerson,
  unmountSkillsPage,
  waitingChange,
  type ShellCall,
} from "./skill-store-test-support";

/**
 * The account's directory, which names the line. The host's own environment
 * list stays Acme: the line uses this label, and the page's pick is the same
 * environment by id.
 */
const PERSONAL = environmentNamed(PERSONAL_ENVIRONMENT_ID, "Personal", true);
const TRAYCERAI = environmentNamed(ENVIRONMENT_ID, "traycerai", false);

let hasFocus: MockInstance<typeof document.hasFocus> | null = null;

beforeEach(() => {
  hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
});

afterEach(() => {
  unmountSkillsPage();
  hasFocus?.mockRestore();
  hasFocus = null;
  useSkillChangeLinesStore.setState({ userId: null, lines: [] });
  useSettingsOpenIntentStore.setState({ intent: null, lastId: 0 });
});

function environmentNamed(
  environmentId: string,
  label: string,
  personal: boolean,
): EnvironmentDescriptor {
  return {
    environmentId,
    ownerKind: personal ? "user" : "organization",
    ownerId: personal ? SIGNED_IN_USER : `team-${environmentId}`,
    roomId: `room-${environmentId}`,
    label,
  };
}

/** The computers Settings lists. The bell does not read this; the page's frame does. */
function hostEnvironments(): EnvironmentListResponseV11 {
  return {
    environments: [
      {
        environmentId: PERSONAL_ENVIRONMENT_ID,
        ownerKind: "user",
        ownerId: SIGNED_IN_USER,
        roomId: "room-personal",
        label: "Personal",
        effectiveRole: "owner",
        kind: "personal",
        hostCount: 1,
        providerHandle: null,
      },
      {
        environmentId: ENVIRONMENT_ID,
        ownerKind: "organization",
        ownerId: "team-a",
        roomId: "room-a",
        label: "Acme",
        effectiveRole: "admin",
        kind: "team",
        hostCount: 1,
        providerHandle: "handle-a",
      },
    ],
  };
}

function environmentOf(call: ShellCall): string {
  const caller = call.body.caller;
  if (typeof caller !== "object" || caller === null) return "";
  if (!("environmentId" in caller)) return "";
  return typeof caller.environmentId === "string" ? caller.environmentId : "";
}

function postedSeen(shell: SkillStoreShell, environmentId: string): boolean {
  return shell
    .callsTo("seen")
    .some((call) => environmentOf(call) === environmentId);
}

function clock(): {
  readonly readAt: number;
  readonly at: (minutes: number) => number;
} {
  const readAt = Date.now();
  return { readAt, at: (minutes) => readAt - minutes * 60_000 };
}

/**
 * One answer for every read until this environment's seen moment moves, and
 * none after it for the bell. The tab's period keeps the rows, now seen.
 */
function showChanges(
  shell: SkillStoreShell,
  readAt: number,
  byEnvironment: ReadonlyMap<string, readonly unknown[]>,
): void {
  shell.activityAnswer = (environmentId, since) => {
    const skills = byEnvironment.get(environmentId) ?? [];
    const seen = postedSeen(shell, environmentId);
    if (since.kind === "seen" && seen) {
      return { readAt, seenUpTo: readAt, skills: [] };
    }
    return { readAt, seenUpTo: seen ? readAt : null, skills };
  };
}

/** The bell, its panel and the Skills page, as one window has them. */
function BellSurface(): ReactNode {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <BellReader />
      <NotificationsPopover
        variant="center"
        onNavigate={() => undefined}
        headingRef={headingRef}
        shellRef={shellRef}
        shellStyle={{}}
        onFilterMenuOpenChange={() => undefined}
      />
      <div data-settings-panel-pane="" data-testid="settings-pane">
        <SkillsSettingsPage />
      </div>
      <MobileNotificationsButton />
      <Toaster />
    </>
  );
}

function mountBell(
  shell: SkillStoreShell,
  environments: readonly EnvironmentDescriptor[],
): void {
  const harness = mountTeamPage(poolSource("admin"), {
    "environment.list": () => hostEnvironments(),
  });
  harness.auth.listEnvironments = () =>
    Promise.resolve({
      kind: "ok",
      list: { environments: [...environments] },
    });
  signInAsPerson(harness, shell);
  useSkillsPickStore.setState({ pick: TEAM_PICK });
  const rootRoute = createRootRoute({ component: BellSurface });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <harness.Wrapper>
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        <RouterProvider router={router} />
      </RunnerHostProvider>
    </harness.Wrapper>,
  );
}

/** The bell's Needs attention section, where its skill rows sit among the notifications. */
function needsAttentionSection(): HTMLElement {
  const section = screen.getByText("Needs attention").closest("section");
  if (section === null) throw new Error("Needs attention has no section");
  return section;
}

/** The bell's Recent activity section, where its changed-without-approval lines sit among the notifications. */
function recentActivitySection(): HTMLElement {
  const section = screen.getByText("Recent activity").closest("section");
  if (section === null) throw new Error("Recent activity has no section");
  return section;
}

/** Where the person's seen moment for `environmentId` was moved to, in the order it was posted. */
function seenUpTo(
  shell: SkillStoreShell,
  environmentId: string,
): readonly unknown[] {
  return shell
    .callsTo("seen")
    .filter((call) => environmentOf(call) === environmentId)
    .map((call) => call.body.upTo);
}

function activityList(): HTMLElement {
  const list = document.querySelector('[aria-label="Activity"]');
  if (!(list instanceof HTMLElement)) throw new Error("Activity has no rows");
  return list;
}

/** One line in each of two environments, each counting a change of its own. */
function mountLinesInBothEnvironments(): {
  readonly shell: SkillStoreShell;
  readonly at: (minutes: number) => number;
} {
  const shell = new SkillStoreShell();
  const { readAt, at } = clock();
  showChanges(
    shell,
    readAt,
    new Map([
      [
        PERSONAL_ENVIRONMENT_ID,
        [
          activitySkill({
            skillId: "notes",
            changes: [activityChange({ at: at(3) })],
          }),
        ],
      ],
      [
        ENVIRONMENT_ID,
        [
          activitySkill({
            skillId: "checks",
            changes: [activityChange({ at: at(2) })],
          }),
        ],
      ],
    ]),
  );
  mountBell(shell, [PERSONAL, TRAYCERAI]);
  return { shell, at };
}

describe("the bell's Changed without approval line", () => {
  it("names one skill, counts the line once, opens Activity, and then the line is gone", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    showChanges(
      shell,
      readAt,
      new Map([
        [
          ENVIRONMENT_ID,
          [
            activitySkill({
              skillId: "migrations",
              changes: [activityChange({ at: at(2) })],
            }),
          ],
        ],
      ]),
    );
    shell.skills = [skillOn(TEAM_OWNER, "migrations", [WHOLE_ENVIRONMENT])];
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();

    const line = await screen.findByRole("button", {
      name: "Integration head updated migrations",
    });
    expect(
      within(recentActivitySection()).getAllByRole("button", {
        name: "Integration head updated migrations",
      }),
    ).toEqual([line]);
    expect(
      screen.getByRole("button", {
        name: "Notifications, 1 changed without approval, status unavailable",
      }),
    ).toBeTruthy();
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();

    await user.click(line);

    expect(
      await screen.findByRole("tab", { name: /^Activity/, selected: true }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        screen.queryByRole("button", {
          name: "Integration head updated migrations",
        }),
      ).toBeNull();
      expect(activityList().textContent).toContain(
        "Edited · Integration head · 2m",
      );
    });
    expect(
      shell.callsTo("seen").some((call) => {
        return (
          environmentOf(call) === ENVIRONMENT_ID && call.body.upTo === readAt
        );
      }),
    ).toBe(true);
    // With nothing else in the feed, the panel says the person is caught up.
    expect(
      within(await screen.findByTestId("notifications-empty")).getByText(
        "You're all caught up",
      ),
    ).toBeTruthy();
    // Still on the page, and named without the notice.
    expect(
      screen.getByRole("button", {
        name: "Notifications, status unavailable",
      }),
    ).toBeTruthy();
  });

  it("counts two skills as one line, and leaves out a change that does not count", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    showChanges(
      shell,
      readAt,
      new Map([
        [
          ENVIRONMENT_ID,
          [
            activitySkill({
              skillId: "migrations",
              changes: [
                activityChange({ at: at(2) }),
                activityChange({ at: at(10), by: byPerson("Scribe") }),
                activityChange({ at: at(20), by: byPerson("Scribe") }),
              ],
            }),
            activitySkill({
              skillId: "checks",
              changes: [
                activityChange({ at: at(4), kind: "created", before: null }),
              ],
            }),
            activitySkill({
              skillId: "handbook",
              changes: [
                activityChange({
                  at: at(6),
                  mine: true,
                  told: false,
                  by: byPerson("Dana"),
                }),
              ],
            }),
            activitySkill({
              skillId: "notes",
              changes: [activityChange({ at: at(8), told: false })],
            }),
          ],
        ],
      ]),
    );
    mountBell(shell, [PERSONAL, TRAYCERAI]);

    expect(
      await screen.findByRole("button", {
        name: "2 skills changed in traycerai",
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /updated migrations/ }),
    ).toBeNull();
    // Two skills are one line, so the bell says 1, not 2.
    expect(
      screen.getByRole("button", {
        name: "Notifications, 1 changed without approval, status unavailable",
      }),
    ).toBeTruthy();
  });

  it("reads a line with its tick up to its newest counted change, and hands the focus the tick held to the heading", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    showChanges(
      shell,
      readAt,
      new Map([
        [
          ENVIRONMENT_ID,
          [
            activitySkill({
              skillId: "migrations",
              changes: [activityChange({ at: at(7) })],
            }),
            activitySkill({
              skillId: "checks",
              changes: [activityChange({ at: at(2) })],
            }),
          ],
        ],
      ]),
    );
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();

    await user.click(await screen.findByTestId("skill-change-line-mark-read"));

    await waitFor(() =>
      expect(screen.queryByTestId("skill-change-line")).toBeNull(),
    );
    // The newest change the line counts, not the moment it was read.
    expect(seenUpTo(shell, ENVIRONMENT_ID)).toEqual([at(2)]);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Notifications" }),
      ),
    );
  });

  it("reads every line with Mark all read, which acts with only lines unread", async () => {
    const { shell, at } = mountLinesInBothEnvironments();
    const user = userEvent.setup();
    await screen.findAllByTestId("skill-change-line");
    const markAll = screen.getByTestId("notifications-mark-all-read");
    expect(markAll.hasAttribute("disabled")).toBe(false);

    await user.click(markAll);

    await waitFor(() => {
      expect(seenUpTo(shell, PERSONAL_ENVIRONMENT_ID)).toEqual([at(3)]);
      expect(seenUpTo(shell, ENVIRONMENT_ID)).toEqual([at(2)]);
    });
  });

  it("reads every line with Clear once it is confirmed", async () => {
    const { shell, at } = mountLinesInBothEnvironments();
    const user = userEvent.setup();
    await screen.findAllByTestId("skill-change-line");

    await user.click(screen.getByTestId("notifications-clear-all"));
    await user.click(await screen.findByTestId("confirm-action"));

    await waitFor(() => {
      expect(seenUpTo(shell, PERSONAL_ENVIRONMENT_ID)).toEqual([at(3)]);
      expect(seenUpTo(shell, ENVIRONMENT_ID)).toEqual([at(2)]);
    });
  });

  it("names a creation, a removal, a restore, and where a skill applies, one line each", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    const restored = environmentNamed("env-restored", "Restored", false);
    const places = environmentNamed("env-places", "Places", false);
    showChanges(
      shell,
      readAt,
      new Map([
        [
          PERSONAL_ENVIRONMENT_ID,
          [
            activitySkill({
              skillId: "notes",
              changes: [
                activityChange({ at: at(2), kind: "created", before: null }),
              ],
            }),
          ],
        ],
        [
          ENVIRONMENT_ID,
          [
            activitySkill({
              skillId: "migrations",
              now: null,
              changes: [
                activityChange({ at: at(3), kind: "removed", before: "lived" }),
              ],
            }),
          ],
        ],
        [
          restored.environmentId,
          [
            activitySkill({
              skillId: "checks",
              changes: [
                activityChange({
                  at: at(4),
                  kind: "restored",
                  before: "gone",
                }),
              ],
            }),
          ],
        ],
        [
          places.environmentId,
          [
            activitySkill({
              skillId: "deploys",
              changes: [
                activityChange({
                  at: at(5),
                  kind: "changed",
                  text: false,
                  places: true,
                }),
              ],
            }),
          ],
        ],
      ]),
    );
    mountBell(shell, [PERSONAL, TRAYCERAI, restored, places]);

    expect(
      await screen.findByRole("button", {
        name: "Integration head created notes",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Integration head removed migrations",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Integration head restored checks",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Integration head changed where deploys applies",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Notifications, 4 changed without approval, status unavailable",
      }),
    ).toBeTruthy();
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  });

  it("shows the waiting decision as a row among Needs attention's and no changed-without-approval line", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    shell.skillsIn.set(ENVIRONMENT_ID, [
      withWaiting(
        skillOn(TEAM_OWNER, "pending", [WHOLE_ENVIRONMENT]),
        "pending-w",
        4,
      ),
    ]);
    showChanges(
      shell,
      readAt,
      new Map([
        [
          ENVIRONMENT_ID,
          [
            activitySkill({
              skillId: "migrations",
              changes: [activityChange({ at: at(5), told: false })],
            }),
          ],
        ],
      ]),
    );
    mountBell(shell, [PERSONAL, TRAYCERAI]);

    await screen.findByTestId("skill-review-item");
    // The waiting skill is also on the Skills page, so the name is read from the bell's section.
    expect(within(needsAttentionSection()).getByText("pending")).toBeTruthy();
    expect(screen.queryByTestId("needs-you-group")).toBeNull();
    expect(screen.queryByTestId("skill-change-line")).toBeNull();
  });

  it("reads Activity again when its line is pressed while Activity is open, and closes the skill open over it", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    const migrations = activitySkill({
      skillId: "migrations",
      changes: [activityChange({ at: at(2) })],
    });
    const checks = activitySkill({
      skillId: "checks",
      changes: [activityChange({ at: at(1), kind: "created", before: null })],
    });
    // The open tab keeps its first period answer until a press mounts it again.
    let revealChecks = false;
    shell.activityAnswer = (environmentId, since) => {
      if (environmentId !== ENVIRONMENT_ID) {
        return { readAt, seenUpTo: null, skills: [] };
      }
      const seen = postedSeen(shell, environmentId);
      if (since.kind === "seen") {
        return {
          readAt,
          seenUpTo: seen ? readAt : null,
          skills: seen ? [checks] : [migrations],
        };
      }
      return {
        readAt,
        seenUpTo: seen ? readAt : null,
        skills: revealChecks ? [checks] : [migrations],
      };
    };
    shell.skills = [
      skillOn(TEAM_OWNER, "migrations", [WHOLE_ENVIRONMENT]),
      skillOn(TEAM_OWNER, "checks", [WHOLE_ENVIRONMENT]),
    ];
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(
      await screen.findByRole("button", {
        name: "Integration head updated migrations",
      }),
    );
    await screen.findByRole("tab", { name: /^Activity/, selected: true });
    await screen.findByRole("button", { name: "migrations" });
    await screen.findByRole("button", {
      name: "Integration head created checks",
    });
    expect(activityList().textContent).toContain("migrations");
    expect(activityList().textContent).not.toContain("checks");

    await user.click(screen.getByRole("button", { name: "migrations" }));
    expect(await screen.findByRole("tab", { name: "History" })).toBeTruthy();

    revealChecks = true;
    await user.click(
      screen.getByRole("button", {
        name: "Integration head created checks",
        hidden: true,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("tab", { name: "History" })).toBeNull();
      expect(activityList().textContent).toContain("checks");
    });
  });
});

/**
 * Two skills waiting for the person's decision in the team, one with two
 * versions, and one in Personal asked between them. The bell lists the
 * requests newest first: gamma (Linter), Personal's journal, then alpha's
 * two versions (Scribe).
 */
function mountWaitingInTeamAndPersonal(): void {
  const shell = new SkillStoreShell();
  shell.skillsIn.set(ENVIRONMENT_ID, [
    {
      ...skillOn(TEAM_OWNER, "alpha", [WHOLE_ENVIRONMENT]),
      waiting: [
        waitingChange({ version: "alpha-w1", at: minutesAgo(30) }),
        waitingChange({ version: "alpha-w2", at: minutesAgo(25) }),
      ],
    },
    {
      ...skillOn(TEAM_OWNER, "gamma", [WHOLE_ENVIRONMENT]),
      waiting: [
        waitingChange({
          version: "gamma-w",
          at: minutesAgo(10),
          by: byBot("Linter"),
        }),
      ],
    },
  ]);
  shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
    withWaiting(
      skillOn(PERSONAL_OWNER, "journal", [WHOLE_ENVIRONMENT]),
      "journal-w",
      20,
    ),
  ]);
  mountBell(shell, [PERSONAL, TRAYCERAI]);
}

describe("the bell's row for several skills waiting in one environment", () => {
  afterEach(() => {
    __resetHostNotificationsStoreForTests();
  });

  it("draws the team's two skills as one row named for its newest request, beside Personal's own row, among Needs attention's", async () => {
    mountWaitingInTeamAndPersonal();

    const group = await screen.findByTestId("skill-review-environment-item");
    expect(
      within(group).getByText("2 skills waiting for approval"),
    ).toBeTruthy();
    expect(
      within(group).getByText("traycerai · latest from Linter"),
    ).toBeTruthy();
    // The newest change's age, not the older one's 30m.
    expect(within(group).getByText("10m")).toBeTruthy();
    // One Review for the row, not one for each skill.
    expect(within(group).getByText("Review")).toBeTruthy();
    const rows = within(needsAttentionSection()).getAllByTestId(
      /^skill-review(-environment)?-item$/,
    );
    expect(rows.map((row) => row.dataset.testid)).toEqual([
      "skill-review-environment-item",
      "skill-review-item",
    ]);
    expect(within(rows[1]).getByText("journal")).toBeTruthy();
    expect(screen.queryByTestId("needs-you-group")).toBeNull();
  });

  it("counts each skill row once in the red number, not each waiting change", async () => {
    // A known summary: while the feed's state is unknown, skill rows leave it so.
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: { entries: [], nextCursor: null },
      summary: { unreadCount: 0, attentionCount: 0 },
    });
    // alpha waits twice, gamma and journal once: four changes, two rows.
    mountWaitingInTeamAndPersonal();

    const bell = await screen.findByRole("button", {
      name: "Notifications, 2 notifications need attention",
    });
    expect(
      within(bell).getByTestId("mobile-notifications-attention-badge")
        .textContent,
    ).toBe("2");
  });

  it("leaves the bell unknown while the feed's state is unknown, though skills wait", async () => {
    mountWaitingInTeamAndPersonal();

    await screen.findByTestId("skill-review-environment-item");
    const bell = screen.getByRole("button", {
      name: "Notifications, status unavailable",
    });
    expect(
      within(bell).queryByTestId("mobile-notifications-attention-badge"),
    ).toBeNull();
  });

  it("opens the team's Needs approval list on the Skills tab with no review open", async () => {
    mountWaitingInTeamAndPersonal();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    // Away from Skills first, so the press has to bring the page back to it.
    await user.click(await screen.findByRole("tab", { name: /^Activity/ }));
    await screen.findByRole("tab", { name: /^Activity/, selected: true });

    const group = await screen.findByTestId("skill-review-environment-item");
    await user.click(group);

    expect(
      await screen.findByRole("tab", { name: /^Skills/, selected: true }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("region", { name: "Needs approval" }),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("brings the Settings pane back to its top on each press of the row, also with Skills already open", async () => {
    mountWaitingInTeamAndPersonal();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const pane = await screen.findByTestId("settings-pane");
    // jsdom's scrollTop holds no value, so give the pane one: a tab left
    // scrolled down the Skills tab.
    let offset = 400;
    Object.defineProperty(pane, "scrollTop", {
      configurable: true,
      get: () => offset,
      set: (value: number) => {
        offset = value;
      },
    });
    const group = await screen.findByTestId("skill-review-environment-item");

    await user.click(group);

    await waitFor(() => expect(pane.scrollTop).toBe(0));
    expect(
      screen.getByRole("tab", { name: /^Skills/, selected: true }),
    ).toBeTruthy();

    // Scrolled down again with Skills open: each press counts, not the first.
    pane.scrollTop = 250;
    await user.click(group);

    await waitFor(() => expect(pane.scrollTop).toBe(0));
  });

  it("closes a skill open over Skills when the row is pressed, and leaves Skills selected", async () => {
    mountWaitingInTeamAndPersonal();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const list = await screen.findByRole("region", { name: "Needs approval" });
    await user.click(within(list).getByRole("button", { name: "gamma" }));
    await screen.findByRole("dialog");

    const group = await screen.findByTestId("skill-review-environment-item");
    await user.click(group);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.getByRole("tab", { name: /^Skills/, selected: true }),
    ).toBeTruthy();
  });

  it("keeps two waiting versions of one skill as two rows, with no row for the environment", async () => {
    const shell = new SkillStoreShell();
    shell.skillsIn.set(ENVIRONMENT_ID, [
      {
        ...skillOn(TEAM_OWNER, "notes", [WHOLE_ENVIRONMENT]),
        waiting: [
          waitingChange({ version: "notes-w1", at: minutesAgo(10) }),
          waitingChange({ version: "notes-w2", at: minutesAgo(30) }),
        ],
      },
    ]);
    mountBell(shell, [PERSONAL, TRAYCERAI]);

    const rows = await screen.findAllByTestId("skill-review-item");
    expect(rows).toHaveLength(2);
    expect(screen.queryByTestId("skill-review-environment-item")).toBeNull();
    expect(
      within(needsAttentionSection()).getAllByTestId("skill-review-item"),
    ).toEqual(rows);
  });

  it("keeps two team skills that only Personal has listed as two rows, and Review opens the change itself", async () => {
    const shell = new SkillStoreShell();
    // Personal lists a team's skill that applies everywhere before the team's
    // own list holds it, but only the team's Needs approval list shows it.
    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
      withWaiting(skillOn(TEAM_OWNER, "alpha", [EVERYWHERE]), "alpha-w", 30),
      withWaiting(skillOn(TEAM_OWNER, "gamma", [EVERYWHERE]), "gamma-w", 10),
    ]);
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    const rows = await screen.findAllByTestId("skill-review-item");
    expect(rows).toHaveLength(2);
    expect(screen.queryByTestId("skill-review-environment-item")).toBeNull();
    expect(
      within(needsAttentionSection()).getAllByTestId("skill-review-item"),
    ).toEqual(rows);

    await user.click(screen.getByText("gamma"));

    expect(await screen.findByRole("dialog", { name: "gamma" })).toBeTruthy();
  });

  it("moves the page from Personal to the team's Needs approval list, with the team's skills in it", async () => {
    mountWaitingInTeamAndPersonal();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    act(() => useSkillsPickStore.getState().setPick(PERSONAL_PICK));
    const personalList = await screen.findByRole("region", {
      name: "Needs approval",
    });
    expect(within(personalList).getByText("journal")).toBeTruthy();

    const group = await screen.findByTestId("skill-review-environment-item");
    await user.click(group);

    await waitFor(() => {
      const list = screen.getByRole("region", { name: "Needs approval" });
      expect(within(list).getByText("gamma")).toBeTruthy();
    });
    const teamList = screen.getByRole("region", { name: "Needs approval" });
    // alpha waits twice, once for each version.
    expect(within(teamList).getAllByText("alpha")).toHaveLength(2);
    expect(within(teamList).queryByText("journal")).toBeNull();
  });
});
