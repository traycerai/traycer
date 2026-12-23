import { useMemo, type ReactNode } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { NeedsApproval } from "@/components/settings/skill-store/needs-approval";
import {
  listRows,
  waitingRows,
} from "@/components/settings/skill-store/skill-list-model";
import { SkillListTab } from "@/components/settings/skill-store/skill-list-tab";
import { OPENING_VIEW } from "@/components/settings/skill-store/skill-list-view";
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
import { createPageQueryClient } from "./page-query-client";

/**
 * THE SKILLS LIST AND NEEDS APPROVAL AT A NARROW WIDTH, in real Chrome.
 *
 * The real `NeedsApproval` panel and `SkillListTab`, laid out by the real list
 * model. The list holds one skill whose last change was made by a bot with a
 * very long name: the row's grid under the `@container/skills` 28rem
 * breakpoint is the claim, and jsdom lays out no grid. `?width=<px>` is the
 * width of both; the settings pane gives it about that much beside the sidebar
 * in a narrow window.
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
            agent: null,
          },
          reason: "Added release gate checks.",
          at: NOW - 25 * MINUTE,
          changes: { text: true, places: false },
        },
      ],
    },
    {
      skillId: "review-rules",
      owner: { kind: "team", name: "Acme", environmentId: null },
      mode: "supervised",
      reviewer: true,
      source: { kind: "repo", label: "acme/kit", customized: true },
      shared: "review-ours",
      inUse: {
        version: "review-ours",
        name: "review-rules",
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
          name: "review-rules",
          description: "Team review rules with compliance gates.",
          places: [{ kind: "environment" }],
          by: {
            person: null,
            bot: {
              chatId: "chat-release",
              name: LONG_BOT_NAME,
              appearance: null,
            },
            agent: null,
          },
          reason: "Added extra check.",
          at: NOW - 25 * MINUTE,
          changes: { text: true, places: false },
        },
        {
          version: "review-source-w2",
          environment: { kind: "team", name: "Acme", environmentId: null },
          gone: false,
          name: "review-rules",
          description: "Upstream updated review rules.",
          places: [{ kind: "environment" }],
          by: {
            person: null,
            bot: null,
            agent: null,
            source: "acme/kit",
          },
          reason: "",
          at: NOW - 40 * MINUTE,
          changes: { text: true, places: false },
        },
      ],
    },
    {
      skillId: "format-rules",
      owner: { kind: "team", name: "Acme", environmentId: null },
      mode: "supervised",
      reviewer: true,
      source: { kind: "repo", label: "acme/kit", customized: true },
      shared: "format-ours",
      inUse: {
        version: "format-ours",
        name: "format-rules",
        description: "Consistent code formatting guidance.",
        places: [{ kind: "environment" }],
        changedAt: NOW - 3 * HOUR,
        by: null,
      },
      waiting: [
        {
          version: "format-source-w1",
          environment: { kind: "team", name: "Acme", environmentId: null },
          gone: false,
          name: "format-rules",
          description: "Upstream updated formatting guidance.",
          places: [{ kind: "environment" }],
          by: {
            person: null,
            bot: null,
            agent: null,
            source: "acme/kit",
          },
          reason: "",
          at: NOW - 15 * MINUTE,
          changes: { text: true, places: false },
        },
      ],
    },
  ],
});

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
  const rows = useMemo(
    () =>
      list.data === undefined || list.data === null
        ? undefined
        : listRows(ENVIRONMENT, list.data),
    [list.data],
  );
  const waiting = useMemo(
    () =>
      list.data === undefined || list.data === null
        ? []
        : waitingRows(ENVIRONMENT, list.data.skills),
    [list.data],
  );
  return (
    <div style={{ width: WIDTH_PX }} className="bg-background text-foreground">
      {list.data === undefined || list.data === null ? null : (
        <NeedsApproval
          environment={ENVIRONMENT}
          rows={waiting}
          newSkillsMode={list.data.newSkillsMode}
          newSkillsIn={list.data.newSkillsIn}
          onChangeNewSkills={noop}
          onOpenReview={noop}
        />
      )}
      <SkillListTab
        pick={PICK}
        rows={rows}
        failed={false}
        onRetry={noop}
        view={OPENING_VIEW}
        onSearch={noop}
        onOpen={noop}
      />
    </div>
  );
}

const queryClient = createPageQueryClient();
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
