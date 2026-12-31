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
 *
 * A `skills-change` event changes the list while it is looked at, as others
 * do: `detail` is a `SkillsChange`.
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

/** Changed `age` minutes ago, on the environment or on one task. */
function skillChanged(name: string, age: number, everywhere: boolean) {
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
        everywhere
          ? { kind: "environment" }
          : { kind: "factory", taskId: "task-release", name: "Release" },
      ],
      changedAt: NOW - age * MINUTE,
      by: null,
    },
    waiting: [],
  };
}

const SKILLS = Array.from({ length: SKILL_COUNT }, (_, index) =>
  skillChanged(
    `skill-${String(index).padStart(3, "0")}`,
    index,
    index < SKILL_COUNT / 2,
  ),
);

interface SkillsChange {
  /** How many new skills come in on top. */
  readonly added: number;
  /** How many of the oldest go. */
  readonly dropped: number;
  /** Skills changed just now, which puts them on top. */
  readonly changed: readonly string[];
}

function changedSkills({ added, dropped, changed }: SkillsChange) {
  return [
    ...Array.from({ length: added }, (_, index) =>
      skillChanged(`newer-${index}`, -2 - index, true),
    ),
    ...SKILLS.slice(0, SKILL_COUNT - dropped).map((skill, index) =>
      changed.includes(skill.skillId)
        ? skillChanged(skill.skillId, -1, index < SKILL_COUNT / 2)
        : skill,
    ),
  ];
}

function skillList(skills: typeof SKILLS): SkillList {
  return skillListSchema.parse({
    reviewer: true,
    newSkillsMode: "self_evolving",
    skills,
  });
}

function noop(): void {
  // The table is only looked through.
}

const SKILL_LIST_QUERY = queryOptions({
  queryKey: ["skill-table-long"],
  queryFn: () => Promise.resolve<SkillList | null>(skillList(SKILLS)),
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
        bot={null}
        onWholeList={noop}
        view={view}
        onView={setView}
        onOpen={noop}
        onReview={noop}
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

window.addEventListener("skills-change", (event) => {
  if (!(event instanceof CustomEvent)) return;
  queryClient.setQueryData(
    SKILL_LIST_QUERY.queryKey,
    skillList(changedSkills(event.detail as SkillsChange)),
  );
});

mountFixturePage(Page);
