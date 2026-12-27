import type { ReactNode } from "react";
import { NeedsApproval } from "@/components/settings/skill-store/needs-approval";
import { useKeptTables } from "@/components/settings/skill-store/use-kept-tables";
import { waitingRows } from "@/components/settings/skill-store/skill-list-model";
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
 * NEEDS APPROVAL AT A NARROW WIDTH, in real Chrome.
 *
 * The real `NeedsApproval` panel over three waiting skills, two of them changed
 * by a bot with a very long name: the rows' grid below the container
 * breakpoints is the claim, and jsdom lays out no grid. `?width=<px>` is the
 * panel's width; the settings pane gives it about that much beside the sidebar
 * in a narrow window.
 */

const NOW = Date.now();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LONG_BOT_NAME =
  "Quarterly release notes and compliance documentation coordinator";
const ENVIRONMENT = {
  environmentId: "env-skill-needs-approval-narrow",
  name: "Acme",
  personal: false,
} as const;

const WIDTH_PX = Number(
  new URLSearchParams(window.location.search).get("width"),
);

/** The environment's skills, as the server sends them. */
const SKILLS: SkillList = skillListSchema.parse({
  reviewer: true,
  newSkillsMode: "supervised",
  skills: [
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

const WAITING = waitingRows(ENVIRONMENT, SKILLS.skills);

function noop(): void {
  // The panel is only looked at.
}

const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "skill-needs-approval-narrow",
  extra: {},
});

/** The panel as its page has it, which holds what is set on its table. */
function NeedsApprovalOnItsPage(): ReactNode {
  return (
    <NeedsApproval
      kept={useKeptTables().needsApproval}
      environment={ENVIRONMENT}
      rows={WAITING}
      newSkillsMode={SKILLS.newSkillsMode}
      newSkillsIn={SKILLS.newSkillsIn}
      onSources={noop}
      onOpenReview={noop}
    />
  );
}

export function Page(): ReactNode {
  return (
    <TestRouterProvider>
      <FixtureProviders
        queryClient={queryClient}
        runnerHost={runnerHost}
        messengerFactory={messengerFactory}
      >
        <div
          style={{ width: WIDTH_PX }}
          className="bg-background text-foreground"
        >
          <NeedsApprovalOnItsPage />
        </div>
      </FixtureProviders>
    </TestRouterProvider>
  );
}

mountFixturePage(Page);
