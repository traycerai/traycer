import { useMemo, type ReactNode } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { listRows } from "@/components/settings/skill-store/skill-list-model";
import { SkillListTab } from "@/components/settings/skill-store/skill-list-tab";
import { OPENING_VIEW } from "@/components/settings/skill-store/skill-list-view";
import {
  skillListSchema,
  type SkillList,
} from "@/lib/skill-store/skill-store-answers";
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
 */

const NOW = Date.now();
const HOUR = 60 * 60_000;
const ENVIRONMENT = {
  environmentId: "env-skill-table-narrow",
  name: "Acme",
  personal: false,
} as const;

const WIDTH_PX = Number(
  new URLSearchParams(window.location.search).get("width"),
);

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

function noop(): void {
  // The table is only looked at.
}

const SKILL_LIST_QUERY = queryOptions({
  queryKey: ["skill-table-narrow"],
  queryFn: () => Promise.resolve<SkillList | null>(SKILLS),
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
  return (
    <div style={{ width: WIDTH_PX }} className="bg-background text-foreground">
      <SkillListTab
        environment={ENVIRONMENT}
        rows={rows}
        failed={false}
        onRetry={noop}
        bot={null}
        onWholeList={noop}
        view={OPENING_VIEW}
        onView={noop}
        onOpen={noop}
        onReview={noop}
      />
    </div>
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
