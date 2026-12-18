import { useMemo, type ReactNode } from "react";
import { QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import {
  listRows,
  pickList,
  waitingLinesFor,
} from "@/components/settings/skill-store/skill-list-model";
import { SkillListTab } from "@/components/settings/skill-store/skill-list-tab";
import type { PickListing } from "@/components/settings/skill-store/use-pick-listing";
import {
  skillListSchema,
  type SkillList,
} from "@/lib/skill-store/skill-store-answers";
import { environmentPick } from "@/lib/skill-store/skills-pick";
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
const HOUR = 60 * 60_000;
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
  reviewer: false,
  skills: [
    {
      skillId: "triage",
      owner: { kind: "team", name: "Acme", environmentId: null },
      frozen: false,
      reviewer: false,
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
            name: "Quarterly release notes and compliance documentation coordinator",
            appearance: null,
          },
        },
      },
      waiting: [],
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
      waiting: waitingLinesFor(PICK, rows, groups, skills.skills),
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
        onOpenSkill={noop}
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
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <SkillListPage />
    </FixtureProviders>
  );
}

mountFixturePage(Page);
