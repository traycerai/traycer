import { useMemo, type ReactNode } from "react";
import { QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import {
  listRows,
  pickList,
  waitingRowsFor,
} from "@/components/settings/skill-store/skill-list-model";
import { SkillListTab } from "@/components/settings/skill-store/skill-list-tab";
import type { PickListing } from "@/components/settings/skill-store/use-pick-listing";
import {
  skillListSchema,
  type SkillList,
} from "@/lib/skill-store/skill-store-answers";
import { environmentPick } from "@/lib/skill-store/skills-pick";
import { TestRouterProvider } from "../with-test-router";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE SKILLS LIST AT A NARROW WIDTH, in real Chrome.
 *
 * The real `SkillListTab`, laid out by the real list model, over one skill
 * whose last change was made by a bot with a very long name: the row's grid
 * under the `@container/skills` 28rem breakpoint is the claim, and jsdom lays
 * out no grid. `?width=<px>` is the list's width; the settings pane gives it
 * about that much beside the sidebar in a narrow window.
 */

const NOW = Date.now();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LONG_BOT_NAME =
  "Quarterly release notes and compliance documentation coordinator";
const ENVIRONMENT = {
  environmentId: "env-skill-list-narrow",
  name: "Acme",
  personal: false,
} as const;
const PICK = environmentPick(ENVIRONMENT);

const WIDTH_PX = Number(
  new URLSearchParams(window.location.search).get("width"),
);

/** The answer the list reads, as the server sends it. */
const SKILLS: SkillList = skillListSchema.parse({
  reviewer: true,
  newSkillsMode: "supervised",
  skills: [
    {
      skillId: "triage",
      owner: { kind: "team", name: "Acme", environmentId: null },
      mode: "self_evolving",
      reviewer: true,
      shared: "triage-v1",
      inUse: {
        version: "triage-v1",
        name: "triage",
        description: "Sort the incoming reports.",
        places: [{ kind: "environment" }],
        changedAt: NOW - HOUR,
        by: {
          person: null,
          bot: {
            chatId: null,
            name: LONG_BOT_NAME,
            appearance: null,
          },
        },
      },
      waiting: [],
    },
    {
      skillId: "release-gate",
      owner: { kind: "team", name: "Acme", environmentId: null },
      mode: "supervised",
      reviewer: true,
      shared: null,
      inUse: null,
      waiting: [
        {
          version: "release-gate-w1",
          environment: { kind: "team", name: "Acme", environmentId: null },
          gone: false,
          name: "release-gate",
          description:
            "Verify release notes and compliance checklist before tagging.",
          places: [
            {
              kind: "factory",
              taskId: "task-release",
              name: "Quarterly release automation pipeline",
            },
          ],
          by: {
            person: null,
            bot: {
              chatId: "chat-release",
              name: LONG_BOT_NAME,
              appearance: null,
            },
            traycer: false,
            agent: null,
          },
          reason: "Added release gate checks.",
          at: NOW - 25 * MINUTE,
          changes: { text: true, places: false },
        },
      ],
    },
    {
      skillId: "copy-review",
      owner: { kind: "team", name: "Acme", environmentId: null },
      mode: "supervised",
      reviewer: true,
      builtIn: { id: "traycer-review", name: "traycer-review", settled: "s1" },
      shared: "review-ours",
      inUse: {
        version: "review-ours",
        name: "traycer-review",
        description: "Team review rules with compliance gates.",
        places: [{ kind: "environment" }],
        changedAt: NOW - 2 * HOUR,
        by: null,
      },
      waiting: [
        {
          version: "review-bot-w1",
          environment: { kind: "team", name: "Acme", environmentId: null },
          gone: false,
          name: "traycer-review",
          description: "Team review rules with compliance gates.",
          places: [{ kind: "environment" }],
          by: {
            person: null,
            bot: {
              chatId: "chat-release",
              name: LONG_BOT_NAME,
              appearance: null,
            },
            traycer: false,
            agent: null,
          },
          reason: "Added extra check.",
          at: NOW - 25 * MINUTE,
          changes: { text: true, places: false },
        },
        {
          version: "review-traycer-w2",
          environment: { kind: "team", name: "Acme", environmentId: null },
          gone: false,
          name: "traycer-review",
          description: "Traycer updated review rules.",
          places: [{ kind: "environment" }],
          by: {
            person: null,
            bot: null,
            traycer: true,
            agent: null,
          },
          reason: "",
          at: NOW - 40 * MINUTE,
          changes: { text: true, places: false },
        },
      ],
    },
    {
      skillId: "copy-format",
      owner: { kind: "team", name: "Acme", environmentId: null },
      mode: "supervised",
      reviewer: true,
      builtIn: { id: "traycer-format", name: "traycer-format", settled: "f1" },
      shared: "format-ours",
      inUse: {
        version: "format-ours",
        name: "traycer-format",
        description: "Consistent code formatting guidance.",
        places: [{ kind: "environment" }],
        changedAt: NOW - 3 * HOUR,
        by: null,
      },
      waiting: [
        {
          version: "format-traycer-w1",
          environment: { kind: "team", name: "Acme", environmentId: null },
          gone: false,
          name: "traycer-format",
          description: "Traycer updated formatting guidance.",
          places: [{ kind: "environment" }],
          by: {
            person: null,
            bot: null,
            traycer: true,
            agent: null,
          },
          reason: "",
          at: NOW - 15 * MINUTE,
          changes: { text: true, places: false },
        },
      ],
    },
  ],
});

function listingOf(skills: SkillList | null | undefined): PickListing {
  if (skills === null || skills === undefined)
    return {
      list: undefined,
      shipped: { kind: "listed" },
      noComputer: false,
      client: null,
    };
  const rows = listRows(ENVIRONMENT, skills.skills, [], []);
  const groups = pickList(PICK, rows, false);
  return {
    list: {
      groups,
      waiting: waitingRowsFor(PICK, rows, groups, skills.skills),
    },
    shipped: { kind: "listed" },
    noComputer: false,
    client: null,
  };
}

function noop(): void {
  // The list is only looked at.
}

const SKILL_LIST_QUERY = queryOptions({
  queryKey: ["skill-list-narrow"],
  queryFn: () => Promise.resolve<SkillList | null>(SKILLS),
  staleTime: Infinity,
});

export function SkillListPage(): ReactNode {
  const list = useQuery(SKILL_LIST_QUERY);
  const listing = useMemo(() => listingOf(list.data), [list.data]);
  return (
    <div style={{ width: WIDTH_PX }} className="bg-background text-foreground">
      <SkillListTab
        pick={PICK}
        list={list}
        listing={listing}
        failed={false}
        onRetry={noop}
        search=""
        onSearch={noop}
        onPick={noop}
        onChangeNewSkills={noop}
        onOpen={noop}
      />
    </div>
  );
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "skill-list-narrow",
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
        <SkillListPage />
      </FixtureProviders>
    </TestRouterProvider>
  );
}

mountFixturePage(Page);
