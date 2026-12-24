import { useMemo, useState, type ReactNode } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { listRows } from "@/components/settings/skill-store/skill-list-model";
import { SkillListTab } from "@/components/settings/skill-store/skill-list-tab";
import {
  OPENING_VIEW,
  type SkillListView,
} from "@/components/settings/skill-store/skill-list-view";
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
 * THE SKILLS TABLE WITH A FEW HUNDRED SKILLS, in real Chrome.
 *
 * The real `SkillListTab` in a pane that scrolls, as the Settings window's
 * does. Which rows are drawn follows the screen, which jsdom has none of.
 * `skill-000` changed last and `skill-299` first, so the table starts in that
 * order; the first half are on the environment and the rest on one task.
 * `?group=who` starts it under headings.
 */

const NOW = Date.now();
const MINUTE = 60_000;
const SKILL_COUNT = 300;
const ENVIRONMENT = {
  environmentId: "env-skill-table-long",
  name: "Acme",
  personal: false,
} as const;

const GROUPED =
  new URLSearchParams(window.location.search).get("group") === "who";

const SKILLS: SkillList = skillListSchema.parse({
  reviewer: true,
  newSkillsMode: "self_evolving",
  skills: Array.from({ length: SKILL_COUNT }, (_, index) => {
    const name = `skill-${String(index).padStart(3, "0")}`;
    return {
      skillId: name,
      owner: { kind: "team", name: "Acme", environmentId: null },
      mode: "self_evolving",
      reviewer: true,
      shared: `${name}-v1`,
      inUse: {
        version: `${name}-v1`,
        name,
        description: "Sort the incoming reports.",
        places: [
          index < SKILL_COUNT / 2
            ? { kind: "environment" }
            : { kind: "factory", taskId: "task-release", name: "Release" },
        ],
        changedAt: NOW - index * MINUTE,
        by: null,
      },
      waiting: [],
    };
  }),
});

function noop(): void {
  // The table is only looked through.
}

const SKILL_LIST_QUERY = queryOptions({
  queryKey: ["skill-table-long"],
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
  const [view, setView] = useState<SkillListView>(
    GROUPED ? { ...OPENING_VIEW, groupBy: "who" } : OPENING_VIEW,
  );
  return (
    <div
      data-settings-panel-pane
      style={{ width: 900, height: 600, overflow: "auto" }}
      className="bg-background text-foreground"
    >
      <SkillListTab
        environment={ENVIRONMENT}
        rows={rows}
        failed={false}
        onRetry={noop}
        view={view}
        onView={setView}
        onOpen={noop}
      />
    </div>
  );
}

const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "skill-table-long",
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
