import "../../../../../__tests__/test-browser-apis";
import { useRef, useState, type ReactNode } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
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
import type { SkillsRequestResult } from "@traycer-clients/shared/host-client/skills-request";
import type {
  EnvironmentDescriptor,
  EnvironmentListResponseV11,
} from "@traycer/protocol/host/environment/contracts";
import { MobileNotificationsButton } from "@/components/notifications/mobile-notifications-button";
import { NotificationsPopover } from "@/components/notifications/notifications-popover";
import {
  mountTeamPage,
  poolSource,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { SkillsSettingsPage } from "@/components/settings/skill-store/skills-settings-page";
import { skillStoreQueryKeys } from "@/lib/query-keys";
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
  findNotice,
  minutesAgo,
  needsApprovalRowButton,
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

/**
 * The bell, its panel and the Skills page, as one window has them. The app
 * unmounts the center when it closes; the toggle does the same here.
 */
function BellSurface(): ReactNode {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const [centerOpen, setCenterOpen] = useState(true);
  return (
    <>
      <BellReader />
      <button
        type="button"
        data-testid="toggle-center"
        onClick={() => setCenterOpen((open) => !open)}
      />
      {centerOpen ? (
        <NotificationsPopover
          variant="center"
          onNavigate={() => undefined}
          headingRef={headingRef}
          shellRef={shellRef}
          shellStyle={{}}
          onFilterMenuOpenChange={() => undefined}
        />
      ) : null}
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
): TeamPageHarness {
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
  return harness;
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
function shellWithLinesInBothEnvironments(): {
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
  return { shell, at };
}

function mountLinesInBothEnvironments(): {
  readonly shell: SkillStoreShell;
  readonly at: (minutes: number) => number;
} {
  const lines = shellWithLinesInBothEnvironments();
  mountBell(lines.shell, [PERSONAL, TRAYCERAI]);
  return lines;
}

/** One line, in the team's environment, counting a change of its own. */
function shellWithOneLine(): {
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
  return { shell, at };
}

function callerEnvironmentOf(body: object): string {
  if (!("caller" in body)) return "";
  const { caller } = body;
  if (typeof caller !== "object" || caller === null) return "";
  if (!("environmentId" in caller)) return "";
  return typeof caller.environmentId === "string" ? caller.environmentId : "";
}

/** How a held write of the seen moment ends: it lands, or it fails. */
interface HeldSeenWrite {
  readonly land: () => void;
  readonly fail: () => void;
}

/**
 * Holds the next write of an environment's seen moment until the test lets it
 * land or fail, and records the environment of every write sent, so a press
 * that sends none can be told from one whose write is held. The shell holds a
 * route for every caller at once, and the lines of two environments are read
 * independently. Installed before the page mounts, which binds the shell's
 * answer; a write with nothing held for it answers at once.
 */
function holdSeenWrites(shell: SkillStoreShell): {
  readonly sent: readonly string[];
  readonly holdNext: (environmentId: string) => HeldSeenWrite;
} {
  const sent: string[] = [];
  const held = new Map<string, PromiseWithResolvers<"land" | "fail">[]>();
  const answer = shell.request;
  shell.request = async (route, body): Promise<SkillsRequestResult> => {
    if (route !== "seen") return answer(route, body);
    const environmentId = callerEnvironmentOf(body);
    sent.push(environmentId);
    const gate = held.get(environmentId)?.shift();
    if (gate !== undefined && (await gate.promise) === "fail")
      return { kind: "no_response" };
    return answer(route, body);
  };
  return {
    sent,
    holdNext: (environmentId) => {
      const gate = Promise.withResolvers<"land" | "fail">();
      held.set(environmentId, [...(held.get(environmentId) ?? []), gate]);
      return {
        land: () => gate.resolve("land"),
        fail: () => gate.resolve("fail"),
      };
    },
  };
}

/** The line that names `skillId`. */
function lineOf(skillId: string): HTMLElement {
  const text = screen.getByRole("button", {
    name: `Integration head updated ${skillId}`,
  });
  const line = text.closest('[data-testid="skill-change-line"]');
  if (!(line instanceof HTMLElement)) throw new Error(`No line for ${skillId}`);
  return line;
}

const LINE_DOTS = "skill-change-line-mark-read-spinner";

describe("while a changed-without-approval line's read is on its way", () => {
  it("shows dots on its tick, which is disabled and ignores a further press, until the read lands", async () => {
    const { shell, at } = shellWithOneLine();
    const writes = holdSeenWrites(shell);
    const landing = writes.holdNext(ENVIRONMENT_ID);
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();
    const tick = await screen.findByTestId("skill-change-line-mark-read");

    await user.click(tick);

    expect(within(tick).getByTestId(LINE_DOTS)).toBeTruthy();
    expect(tick.getAttribute("aria-busy")).toBe("true");
    expect(tick.hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Mark as read" })).toBe(tick);
    await user.click(tick);

    landing.land();
    await waitFor(() =>
      expect(screen.queryByTestId("skill-change-line")).toBeNull(),
    );
    expect(writes.sent).toEqual([ENVIRONMENT_ID]);
    expect(seenUpTo(shell, ENVIRONMENT_ID)).toEqual([at(2)]);
  });

  it("takes the dots away when the read fails, says so, keeps the focus on the row, and lets the tick read the line again", async () => {
    const { shell } = shellWithOneLine();
    const writes = holdSeenWrites(shell);
    const failing = writes.holdNext(ENVIRONMENT_ID);
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();
    const tick = await screen.findByTestId("skill-change-line-mark-read");
    await user.click(tick);
    expect(within(tick).getByTestId(LINE_DOTS)).toBeTruthy();

    failing.fail();

    await findNotice("Couldn't mark these changes as read.");
    await waitFor(() =>
      expect(within(tick).queryByTestId(LINE_DOTS)).toBeNull(),
    );
    expect(tick.getAttribute("aria-busy")).toBe("false");
    expect(tick.hasAttribute("disabled")).toBe(false);
    expect(document.activeElement).toBe(
      screen.getByTestId("skill-change-line"),
    );
    await user.click(tick);
    await waitFor(() =>
      expect(screen.queryByTestId("skill-change-line")).toBeNull(),
    );
    expect(writes.sent).toEqual([ENVIRONMENT_ID, ENVIRONMENT_ID]);
  });

  it("shows dots on the line whose tick was pressed only, and ends each line's with its own write", async () => {
    const { shell } = shellWithLinesInBothEnvironments();
    const writes = holdSeenWrites(shell);
    const personal = writes.holdNext(PERSONAL_ENVIRONMENT_ID);
    const team = writes.holdNext(ENVIRONMENT_ID);
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();
    await screen.findAllByTestId("skill-change-line");

    await user.click(
      within(lineOf("notes")).getByTestId("skill-change-line-mark-read"),
    );
    expect(within(lineOf("notes")).queryByTestId(LINE_DOTS)).not.toBeNull();
    expect(within(lineOf("checks")).queryByTestId(LINE_DOTS)).toBeNull();
    await user.click(
      within(lineOf("checks")).getByTestId("skill-change-line-mark-read"),
    );

    // The first read lands while the latest is still on its way.
    personal.land();
    await waitFor(() =>
      expect(
        screen.queryByRole("button", {
          name: "Integration head updated notes",
        }),
      ).toBeNull(),
    );
    expect(within(lineOf("checks")).queryByTestId(LINE_DOTS)).not.toBeNull();
    team.land();
    await waitFor(() =>
      expect(screen.queryByTestId("skill-change-line")).toBeNull(),
    );
  });

  it.each([
    {
      header: "Mark all as read",
      pending: "notifications-mark-all-read",
      idle: "notifications-clear-all",
      press: async (user: UserEvent): Promise<void> => {
        await user.click(screen.getByTestId("notifications-mark-all-read"));
      },
    },
    {
      header: "Clear notifications",
      pending: "notifications-clear-all",
      idle: "notifications-mark-all-read",
      press: async (user: UserEvent): Promise<void> => {
        await user.click(screen.getByTestId("notifications-clear-all"));
        await user.click(await screen.findByTestId("confirm-action"));
      },
    },
  ])(
    "shows $header as pending, and not the other header action, until every line's read has landed",
    async ({ pending, idle, press }) => {
      const { shell } = shellWithLinesInBothEnvironments();
      const writes = holdSeenWrites(shell);
      const personal = writes.holdNext(PERSONAL_ENVIRONMENT_ID);
      const team = writes.holdNext(ENVIRONMENT_ID);
      mountBell(shell, [PERSONAL, TRAYCERAI]);
      const user = userEvent.setup();
      await screen.findAllByTestId("skill-change-line");

      await press(user);

      const button = screen.getByTestId(pending);
      expect(button.hasAttribute("disabled")).toBe(true);
      expect(button.getAttribute("aria-busy")).toBe("true");
      expect(within(button).getByTestId(`${pending}-spinner`)).toBeTruthy();
      expect(screen.getByTestId(idle).getAttribute("aria-busy")).toBe("false");
      expect(screen.queryByTestId(`${idle}-spinner`)).toBeNull();
      // One line's read landing is not every line's.
      personal.land();
      await waitFor(() =>
        expect(
          screen.queryByRole("button", {
            name: "Integration head updated notes",
          }),
        ).toBeNull(),
      );
      expect(button.getAttribute("aria-busy")).toBe("true");
      team.land();
      await waitFor(() =>
        expect(button.getAttribute("aria-busy")).toBe("false"),
      );
      expect(within(button).queryByTestId(`${pending}-spinner`)).toBeNull();
    },
  );

  it("still shows a line's tick and Mark all as pending after the center is closed and opened again, and clears both when their reads land", async () => {
    const { shell } = shellWithLinesInBothEnvironments();
    const writes = holdSeenWrites(shell);
    const personal = writes.holdNext(PERSONAL_ENVIRONMENT_ID);
    const team = writes.holdNext(ENVIRONMENT_ID);
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();
    await screen.findAllByTestId("skill-change-line");
    await user.click(
      within(lineOf("notes")).getByTestId("skill-change-line-mark-read"),
    );
    await user.click(screen.getByTestId("notifications-mark-all-read"));

    await user.click(screen.getByTestId("toggle-center"));
    expect(screen.queryByTestId("skill-change-line")).toBeNull();
    await user.click(screen.getByTestId("toggle-center"));

    await screen.findAllByTestId("skill-change-line");
    expect(within(lineOf("notes")).queryByTestId(LINE_DOTS)).not.toBeNull();
    expect(
      within(screen.getByTestId("notifications-mark-all-read")).queryByTestId(
        "notifications-mark-all-read-spinner",
      ),
    ).not.toBeNull();
    personal.land();
    team.land();
    await waitFor(() =>
      expect(screen.queryByTestId("skill-change-line")).toBeNull(),
    );
    await waitFor(() =>
      expect(
        screen
          .getByTestId("notifications-mark-all-read")
          .getAttribute("aria-busy"),
      ).toBe("false"),
    );
  });

  it("shows each header action as pending only for its own reads, when a second line arrives while the first is being read", async () => {
    const shell = new SkillStoreShell();
    const { readAt, at } = clock();
    const changes = new Map<string, readonly unknown[]>([
      [
        ENVIRONMENT_ID,
        [
          activitySkill({
            skillId: "checks",
            changes: [activityChange({ at: at(2) })],
          }),
        ],
      ],
    ]);
    showChanges(shell, readAt, changes);
    const writes = holdSeenWrites(shell);
    const teamRead = writes.holdNext(ENVIRONMENT_ID);
    const personalRead = writes.holdNext(PERSONAL_ENVIRONMENT_ID);
    const harness = mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();
    await screen.findByTestId("skill-change-line");
    await user.click(screen.getByTestId("notifications-mark-all-read"));
    // Personal's change arrives while the team's line is being read: the
    // reader's next round, which a write on a skill also starts at once.
    changes.set(PERSONAL_ENVIRONMENT_ID, [
      activitySkill({
        skillId: "notes",
        changes: [activityChange({ at: at(3) })],
      }),
    ]);
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.reviewRounds(SIGNED_IN_USER),
      });
    });
    await screen.findByRole("button", {
      name: "Integration head updated notes",
    });

    await user.click(screen.getByTestId("notifications-clear-all"));
    await user.click(await screen.findByTestId("confirm-action"));

    const markAll = screen.getByTestId("notifications-mark-all-read");
    const clear = screen.getByTestId("notifications-clear-all");
    expect(markAll.getAttribute("aria-busy")).toBe("true");
    expect(clear.getAttribute("aria-busy")).toBe("true");
    // Clear's read lands first, and Mark all's has not.
    personalRead.land();
    await waitFor(() => expect(clear.getAttribute("aria-busy")).toBe("false"));
    expect(markAll.getAttribute("aria-busy")).toBe("true");
    teamRead.land();
    await waitFor(() =>
      expect(markAll.getAttribute("aria-busy")).toBe("false"),
    );
    expect(writes.sent).toEqual([ENVIRONMENT_ID, PERSONAL_ENVIRONMENT_ID]);
  });

  it("disables Mark all as read and Clear while every line is already being read and no notification waits", async () => {
    const { shell } = shellWithLinesInBothEnvironments();
    const writes = holdSeenWrites(shell);
    const personal = writes.holdNext(PERSONAL_ENVIRONMENT_ID);
    const team = writes.holdNext(ENVIRONMENT_ID);
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();
    await screen.findAllByTestId("skill-change-line");
    await user.click(
      within(lineOf("notes")).getByTestId("skill-change-line-mark-read"),
    );
    await user.click(
      within(lineOf("checks")).getByTestId("skill-change-line-mark-read"),
    );

    for (const action of [
      "notifications-mark-all-read",
      "notifications-clear-all",
    ]) {
      const button = screen.getByTestId(action);
      expect(button.hasAttribute("disabled")).toBe(true);
      expect(button.getAttribute("aria-busy")).toBe("false");
    }
    personal.land();
    team.land();
    await waitFor(() =>
      expect(screen.queryByTestId("skill-change-line")).toBeNull(),
    );
  });
});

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

  it("reads a line with its tick up to its newest counted change, keeps the focus the tick held on the row while it reads, and hands it to the heading once it is read", async () => {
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
    const writes = holdSeenWrites(shell);
    const landing = writes.holdNext(ENVIRONMENT_ID);
    mountBell(shell, [PERSONAL, TRAYCERAI]);
    const user = userEvent.setup();
    const tick = await screen.findByTestId("skill-change-line-mark-read");
    tick.focus();

    await user.keyboard("{Enter}");

    // The tick is disabled while its read runs, so the row holds the focus.
    expect(document.activeElement).toBe(
      screen.getByTestId("skill-change-line"),
    );
    landing.land();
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
    await user.click(needsApprovalRowButton(list, "gamma", false));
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
    // alpha has two waiting versions folded into one competing row.
    expect(within(teamList).getAllByText("alpha")).toHaveLength(1);
    expect(within(teamList).getByText("2 changes")).toBeTruthy();
    expect(within(teamList).queryByText("journal")).toBeNull();
  });
});
