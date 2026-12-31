/* oxlint-disable react/only-export-components -- Test harness exports helpers alongside its JSX fixtures. */
import { useRef, useState, type ReactNode } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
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
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { SkillsSettingsPage } from "@/components/settings/skill-store/skills-settings-page";
import { SkillsSidebarCount } from "@/components/settings/skill-store/skills-sidebar-count";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { BellReader } from "./bell-reader";
import { PERSONAL_OWNER, TEAM_OWNER, skillOn } from "./skill-list-world";
import {
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  byBot,
  logEntry,
  signInAsPerson,
  waitingChange,
  type ListedSkill,
  type LogEntry,
  type ShellCall,
  type WaitingChange,
} from "./skill-store-test-support";
import { skillLine, textEdit } from "./history-test-support";

/**
 * The bell, its panel and the Skills page as one window has them, over a
 * team and Personal where changes wait for the person's decision.
 */

/**
 * The account's directory, which names the line. The host's own environment
 * list stays Acme: the line uses this label, and the page's pick is the same
 * environment by id.
 */
export const PERSONAL = environmentNamed(
  PERSONAL_ENVIRONMENT_ID,
  "Personal",
  true,
);
export const TRAYCERAI = environmentNamed(ENVIRONMENT_ID, "traycerai", false);

export function environmentNamed(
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

export function environmentOf(call: ShellCall): string {
  const caller = call.body.caller;
  if (typeof caller !== "object" || caller === null) return "";
  if (!("environmentId" in caller)) return "";
  return typeof caller.environmentId === "string" ? caller.environmentId : "";
}

/**
 * Answers `log` as the store does: `entries` of the environment asked for,
 * newest first, and for the bell only those after the seen moment, which is
 * `opening`'s or the latest one written. Called before the page is mounted,
 * which binds the shell.
 */
export function answerLog(
  shell: SkillStoreShell,
  readAt: number,
  entries: (environmentId: string) => readonly LogEntry[],
  opening: ReadonlyMap<string, number>,
): void {
  const answer = shell.request;
  shell.request = async (route, body) => {
    const result = await answer(route, body);
    if (route !== "log" || result.kind !== "answered") return result;
    const fields = Object.fromEntries(Object.entries(body));
    const environmentId = environmentOf({ route, body: fields });
    const moments = [
      opening.get(environmentId),
      ...seenUpTo(shell, environmentId),
    ].filter((moment): moment is number => typeof moment === "number");
    const seen = moments.length === 0 ? null : Math.max(...moments);
    const sent = entries(environmentId).filter(
      (entry) => fields.view !== "unseen" || seen === null || entry.at > seen,
    );
    return {
      ...result,
      text: JSON.stringify({ readAt, seenUpTo: seen, entries: sent }),
    };
  };
}

export function clock(): {
  readonly readAt: number;
  readonly at: (minutes: number) => number;
} {
  const readAt = Date.now();
  return { readAt, at: (minutes) => readAt - minutes * 60_000 };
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
      <SkillsSidebarCount />
      <Toaster />
    </>
  );
}

export function mountBell(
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
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: ENVIRONMENT_ID },
  });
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

/** The bell's Recent activity section, where its changed-without-approval lines and its waiting rows sit among the notifications. */
export function recentActivitySection(): HTMLElement {
  const section = screen.getByText("Recent activity").closest("section");
  if (section === null) throw new Error("Recent activity has no section");
  return section;
}

/** Where the person's seen moment for `environmentId` was moved to, in the order it was posted. */
export function seenUpTo(
  shell: SkillStoreShell,
  environmentId: string,
): readonly unknown[] {
  return shell
    .callsTo("seen")
    .filter((call) => environmentOf(call) === environmentId)
    .map((call) => call.body.upTo);
}

export const REQUEST_ROW = "skill-review-item";
export const ENVIRONMENT_ROW = "skill-review-environment-item";
export const REQUEST_TICK = "skill-review-item-mark-read";
export const ENVIRONMENT_TICK = "skill-review-environment-item-mark-read";

/** A waiting row is unread while its tick sits beside its body, and read once the tick is gone. */
export type Reading = "unread" | "read";

/** The bodies of the waiting rows `testId` names that Recent activity lists as unread or as read. */
export function waitingRows(reading: Reading, testId: string): HTMLElement[] {
  const recent = screen.queryByText("Recent activity")?.closest("section");
  if (!(recent instanceof HTMLElement)) return [];
  return within(recent)
    .queryAllByTestId(testId)
    .filter(
      (body) =>
        (within(rowAround(body)).queryByTestId(`${testId}-mark-read`) !==
          null) ===
        (reading === "unread"),
    );
}

export async function waitingRowIn(
  reading: Reading,
  testId: string,
): Promise<HTMLElement> {
  return waitFor(() => {
    const row = waitingRows(reading, testId).at(0);
    if (row === undefined) throw new Error(`No ${reading} ${testId}`);
    return row;
  });
}

/** The row around a waiting row's body: it carries the feed id, and the tick sits beside the body in it. */
export function rowAround(body: HTMLElement): HTMLElement {
  const row = body.closest<HTMLElement>("[data-notification-id]");
  if (row === null) throw new Error("A waiting row's body has no row");
  return row;
}

/** A feed whose state is known and empty: while it is unknown, the bell draws no mark from the skill news. */
export function knownEmptyFeed(): void {
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries: [], nextCursor: null },
    recent: { entries: [], nextCursor: null },
    summary: { unreadCount: 0, attentionCount: 0 },
  });
}

interface CountedChange {
  readonly skillId: string;
  readonly at: number;
}

export interface WaitingWorld {
  readonly shell: SkillStoreShell;
  readonly at: (minutes: number) => number;
  /** The seen moment the cloud holds for an environment before any write moves it; one with none has never been looked at. */
  readonly openingSeen: Map<string, number>;
  /** The changes that make an environment's changed-without-approval line while they are later than its seen moment. */
  readonly counted: Map<string, CountedChange[]>;
}

export function skillWithChange(
  skill: ListedSkill,
  change: WaitingChange,
): ListedSkill {
  return { ...skill, waiting: [change] };
}

/**
 * The team has two skills waiting, alpha asked 30 minutes ago and gamma 10, so
 * the bell draws them as one environment row; Personal has one, journal, asked
 * 20 minutes ago, as a request row. Each environment answers its seen moment as
 * the cloud keeps it: the opening one, moved up by every write the shell has
 * taken, and never back.
 */
export function waitingWorld(): WaitingWorld {
  const shell = new SkillStoreShell();
  const { readAt, at } = clock();
  shell.skillsIn.set(ENVIRONMENT_ID, [
    skillWithChange(
      skillOn(TEAM_OWNER, "alpha", [WHOLE_ENVIRONMENT]),
      waitingChange({ version: "alpha-w", at: at(30) }),
    ),
    skillWithChange(
      skillOn(TEAM_OWNER, "gamma", [WHOLE_ENVIRONMENT]),
      waitingChange({ version: "gamma-w", at: at(10), by: byBot("Linter") }),
    ),
  ]);
  shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
    skillWithChange(
      skillOn(PERSONAL_OWNER, "journal", [WHOLE_ENVIRONMENT]),
      waitingChange({ version: "journal-w", at: at(20) }),
    ),
  ]);
  const openingSeen = new Map<string, number>();
  const counted = new Map<string, CountedChange[]>();
  answerLog(
    shell,
    readAt,
    (environmentId) =>
      (counted.get(environmentId) ?? [])
        .toSorted((a, b) => b.at - a.at)
        .map((change) =>
          logEntry({
            at: change.at,
            by: byBot("Integration head"),
            lines: [skillLine(change.skillId, textEdit("before", "after"))],
          }),
        ),
    openingSeen,
  );
  return { shell, at, openingSeen, counted };
}

export function mountWaitingWorld(world: WaitingWorld): TeamPageHarness {
  knownEmptyFeed();
  return mountBell(world.shell, [PERSONAL, TRAYCERAI]);
}

/** Reads the reviewer's lists and activity again, as the reader's next round does. */
export async function readAgain(harness: TeamPageHarness): Promise<void> {
  await act(async () => {
    await harness.queryClient.invalidateQueries({
      queryKey: skillStoreQueryKeys.reviewRounds(SIGNED_IN_USER),
    });
  });
}
