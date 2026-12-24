import { useMemo, type ReactNode } from "react";
import { SETTINGS_STICKY_TOOLBAR_CLEARANCE } from "@/components/settings/settings-row-layout";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { listRows } from "@/components/settings/skill-store/skill-list-model";
import { SkillListTab } from "@/components/settings/skill-store/skill-list-tab";
import {
  ALL_OPEN,
  OPENING_VIEW,
  type SkillListView,
} from "@/components/settings/skill-store/skill-list-view";
import { SkillsPageShell } from "@/components/settings/skill-store/skills-page-shell";
import {
  skillListSchema,
  type SkillList,
} from "@/lib/skill-store/skill-store-answers";
import { cn } from "@/lib/utils";
import { TestRouterProvider } from "../with-test-router";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * THE SKILLS TABLE AT A NARROW WIDTH, in real Chrome.
 *
 * The real `SkillListTab` over one skill with long words in every column: a
 * factory and a bot with long names, and a long repository name. The row's grid
 * under the `@container/skills` 36rem breakpoint is the claim, and jsdom lays
 * out no grid. `?width=<px>` is the list's width.
 *
 * `?pane=page|dialog` is the Skills page instead: sixty skills grouped by
 * source, in `SkillsPageShell`, in a pane built as `SettingsModalContent`
 * builds it, on the surface Settings is drawn on there.
 */

const NOW = Date.now();
const HOUR = 60 * 60_000;
const ENVIRONMENT = {
  environmentId: "env-skill-table-narrow",
  name: "Acme",
  personal: false,
} as const;

const PARAMS = new URLSearchParams(window.location.search);
const WIDTH_PX = Number(PARAMS.get("width"));
const PANE_SURFACE = PARAMS.get("pane");

/** The answer the list reads, as the server sends it. */
const SKILLS: SkillList = skillListSchema.parse({
  reviewer: true,
  newSkillsMode: "supervised",
  skills: [
    {
      skillId: "incident-triage",
      owner: { kind: "team", name: "Acme", environmentId: null },
      mode: "self_evolving",
      reviewer: true,
      source: {
        kind: "repo",
        label: "acme-platform-engineering/agent-skills-collection",
      },
      shared: "incident-triage-v1",
      inUse: {
        version: "incident-triage-v1",
        name: "incident-triage",
        description:
          "Sort the incoming incident reports by urgency, tag their owners and open a follow-up for each one that nobody has picked up.",
        places: [
          {
            kind: "factory",
            taskId: "task-release",
            name: "Quarterly release automation pipeline",
            taskKind: "factory",
          },
          {
            kind: "bot",
            taskId: "task-release",
            chatId: "chat-release",
            name: "Release notes and compliance documentation coordinator",
          },
        ],
        changedAt: NOW - HOUR,
        by: { person: "Dana", bot: null },
      },
      waiting: [],
    },
  ],
});

const PANE_SOURCES = ["acme/alpha", "acme/beta", "acme/gamma"] as const;

const PANE_SKILLS: SkillList = skillListSchema.parse({
  ...SKILLS,
  skills: PANE_SOURCES.flatMap((label) =>
    Array.from({ length: 20 }, (_unused, index) => {
      const skill = SKILLS.skills[0];
      const name = `${label.slice("acme/".length)}-skill-${String(index)}`;
      return {
        ...skill,
        skillId: name,
        source: { kind: "repo", label },
        inUse: { ...skill.inUse, name },
      };
    }),
  ),
});

const PANE_VIEW: SkillListView = {
  ...OPENING_VIEW,
  groupBy: "source",
  folding: ALL_OPEN,
};

function noop(): void {
  // The table is only looked at.
}

const SKILL_LIST_QUERY = queryOptions({
  queryKey: ["skill-table-narrow"],
  queryFn: () =>
    Promise.resolve<SkillList | null>(
      PANE_SURFACE === null ? SKILLS : PANE_SKILLS,
    ),
  staleTime: Infinity,
});

export function SkillTablePage(): ReactNode {
  const list = useQuery(SKILL_LIST_QUERY);
  const rows = useMemo(
    () =>
      list.data === undefined || list.data === null
        ? undefined
        : listRows(ENVIRONMENT, list.data),
    [list.data],
  );
  const tab = (
    <SkillListTab
      environment={ENVIRONMENT}
      rows={rows}
      failed={false}
      onRetry={noop}
      view={PANE_SURFACE === null ? OPENING_VIEW : PANE_VIEW}
      onView={noop}
      onOpen={noop}
    />
  );
  if (PANE_SURFACE === null)
    return (
      <div
        style={{ width: WIDTH_PX }}
        className="bg-background text-foreground"
      >
        {tab}
      </div>
    );
  const dialog = PANE_SURFACE === "dialog";
  return (
    <main
      data-testid="surface"
      data-slot={dialog ? "dialog-content" : undefined}
      className={cn(
        "flex h-screen text-foreground",
        dialog ? "bg-popover" : "bg-background",
      )}
    >
      <div
        data-testid="pane"
        data-settings-panel-pane
        className={cn(
          "relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto",
          SETTINGS_STICKY_TOOLBAR_CLEARANCE,
        )}
      >
        <SkillsPageShell actions={null}>{tab}</SkillsPageShell>
      </div>
    </main>
  );
}

const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "skill-table-narrow",
  extra: {},
});

export function Page(): ReactNode {
  return (
    <TestRouterProvider>
      <FixtureProviders
        queryClient={queryClient}
        runnerHost={runnerHost}
        messengerFactory={messengerFactory}
      >
        <SkillTablePage />
      </FixtureProviders>
    </TestRouterProvider>
  );
}

mountFixturePage(Page);
