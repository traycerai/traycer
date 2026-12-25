import { useEffect, useRef, type ReactNode } from "react";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  SkillsRequestResult,
  SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { ActivityTab } from "@/components/settings/skill-store/activity-tab";
import { useHostBinding } from "@/lib/host";
import { DEFAULT_UI_FONT_SIZE } from "@/stores/settings/settings-store";
import { TestRouterProvider } from "../with-test-router";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * THE ACTIVITY TABLE AT A WIDE AND A NARROW WIDTH, in real Chrome.
 *
 * The real `ActivityTab` over two changes and two pull requests, some by a bot
 * with a very long name, a repository's own update, whose words are long, and a
 * declined removal, which opens nothing, and an accepted change from someone
 * other than the admin, whose name follows the decision. The newest change came
 * after the seen moment, so both headings show. Whether the columns sit under
 * their heads, a row stacks and nothing runs over, or a heading stays over its
 * rows, is layout, which jsdom does not do.
 * `?width=<px>` is the tab's width, `?seen=all` has nothing new to the person,
 * `?extra=<n>` adds n changes on each side of the seen moment, and
 * `?height=<px>` puts the tab in a pane of that height, which scrolls as the
 * Settings window's does, and `?window` puts it on that window's surface.
 *
 * SIGN-IN IS FAKED, because this page is about layout: the window's real
 * `AuthService` is signed in with a token the fixture's runner host accepts,
 * and the runner host answers the Activity read itself.
 */

const NOW = Date.now();
const MINUTE = 60_000;
const SIGN_IN_TOKEN = "skill-activity-narrow-token";
const VIEWER_ID = "user-viewer";
const LONG_BOT_NAME =
  "Quarterly release notes and compliance documentation coordinator";
const ENVIRONMENT = {
  environmentId: "env-skill-activity-narrow",
  name: "Acme",
  personal: false,
} as const;

const PARAMS = new URLSearchParams(window.location.search);
const WIDTH_PX = Number(PARAMS.get("width"));
const HEIGHT_PX = Number(PARAMS.get("height"));
const EXTRA = Number(PARAMS.get("extra"));
const IN_WINDOW = PARAMS.has("window");
const SEEN_UP_TO = NOW - (PARAMS.has("seen") ? 0 : 30 * MINUTE);

const BOT = {
  person: null,
  bot: { chatId: null, name: LONG_BOT_NAME, appearance: null },
  source: null,
  agent: null,
};

/** One plain edit of a skill of its own, `minutes` ago. */
function edited(skillId: string, minutes: number) {
  return {
    skillId,
    name: skillId,
    owner: { kind: "team", name: "Acme" },
    now: `${skillId}-v2`,
    places: [{ kind: "environment" }],
    changes: [
      {
        version: `${skillId}-v2`,
        before: `${skillId}-v1`,
        at: NOW - minutes * MINUTE,
        change: { kind: "changed", text: true, places: false },
        by: BOT,
        mine: false,
        told: false,
      },
    ],
  };
}

const EXTRA_SKILLS = Array.from({ length: EXTRA }, (_, index) => [
  edited(`new-skill-${String(index)}`, 6 + index / 4),
  edited(`earlier-skill-${String(index)}`, 150 + index),
]).flat();

/** The `activity` answer, as the server sends it. */
const ACTIVITY = {
  readAt: NOW,
  seenUpTo: SEEN_UP_TO,
  skills: [
    ...EXTRA_SKILLS,
    {
      skillId: "release-notes",
      name: "release-notes-and-changelog-checklist",
      owner: { kind: "team", name: "Acme" },
      now: "release-v2",
      places: [{ kind: "environment" }],
      changes: [
        {
          version: "release-v2",
          before: "release-v1",
          at: NOW - 5 * MINUTE,
          change: { kind: "changed", text: true, places: true },
          by: BOT,
          mine: false,
          told: false,
        },
        {
          version: "release-v1",
          before: null,
          at: NOW - 120 * MINUTE,
          change: { kind: "created" },
          by: {
            person: "Dana",
            avatarUrl: null,
            bot: null,
            source: null,
            agent: null,
          },
          mine: false,
          told: false,
        },
      ],
    },
    {
      skillId: "lint-rules",
      name: "lint-rules",
      owner: { kind: "team", name: "Acme" },
      now: "lint-v2",
      places: [{ kind: "environment" }],
      changes: [
        {
          version: "lint-v2",
          before: "lint-v1",
          at: NOW - 100 * MINUTE,
          change: { kind: "changed", text: true, places: false },
          by: {
            person: null,
            bot: null,
            source: "tinyforge/agent-skills",
            agent: null,
          },
          mine: false,
          told: false,
        },
      ],
    },
  ],
  decisions: [
    {
      request: "old-runbook-gone",
      at: NOW - 110 * MINUTE,
      outcome: "declined",
      kind: "removal",
      skillId: "old-runbook",
      name: "old-runbook",
      owner: { kind: "team", name: "Acme" },
      before: "old-runbook-v1",
      version: null,
      by: {
        person: "Dana",
        avatarUrl: null,
        bot: null,
        source: null,
        agent: null,
      },
      askedBy: BOT,
      mine: false,
    },
    {
      request: "on-call-guide-v2",
      at: NOW - 130 * MINUTE,
      outcome: "accepted",
      kind: "change",
      skillId: "on-call-guide",
      name: "on-call-guide",
      owner: { kind: "team", name: "Acme" },
      before: "on-call-guide-v1",
      version: "on-call-guide-v2",
      by: {
        person: "Dana",
        avatarUrl: null,
        bot: null,
        source: null,
        agent: null,
      },
      askedBy: {
        person: "Mo Member",
        avatarUrl: null,
        bot: null,
        source: null,
        agent: null,
      },
      mine: false,
    },
  ],
  pullRequests: [
    {
      at: NOW - 60 * MINUTE,
      kind: "merged",
      skillId: null,
      name: "deploy-runbook",
      repository: "acme/skills",
      number: 1234,
      url: "https://github.com/acme/skills/pull/1234",
      by: BOT,
    },
    {
      at: NOW - 90 * MINUTE,
      kind: "raised",
      skillId: null,
      name: "triage-steps",
      repository: "acme/skills",
      number: 7,
      url: "https://github.com/acme/skills/pull/7",
      by: {
        person: null,
        bot: { chatId: null, name: "Scribe", appearance: null },
        source: null,
        agent: null,
      },
    },
  ],
};

const baseUser = createAuthenticatedUserFixture(undefined);
const fixtureUser = createAuthenticatedUserFixture({
  user: { ...baseUser.user, id: VIEWER_ID },
});

function answered(body: object): Promise<SkillsRequestResult> {
  return Promise.resolve({
    kind: "answered",
    status: 200,
    text: JSON.stringify(body),
  });
}

/** A runner host that accepts the fixture's sign-in and serves Activity. */
class ActivityRunnerHost extends MockRunnerHost {
  override validateAuthTokenIdentity(bearer: string) {
    return Promise.resolve(
      bearer === SIGN_IN_TOKEN
        ? { kind: "valid" as const, user: fixtureUser }
        : { kind: "rejected" as const },
    );
  }

  override skillsRequest(
    _bearerToken: string,
    route: SkillsRoute,
    _body: object,
  ): Promise<SkillsRequestResult> {
    if (route === "activity") return answered(ACTIVITY);
    if (route === "seen") return answered({ seenUpTo: NOW });
    return Promise.reject(new Error(`The page does not ask for ${route}.`));
  }
}

const runnerHost = new ActivityRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

await runnerHost.tokenStore.signIn(
  { token: SIGN_IN_TOKEN, refreshToken: "skill-activity-narrow-refresh" },
  credentialsIdentityFromAuthenticatedUser(fixtureUser),
);

function noop(): void {
  // The table is only looked at.
}

function SignedInActivity(): ReactNode {
  const auth = useHostBinding()?.auth ?? null;
  const started = useRef(false);
  useEffect(() => {
    if (auth === null || started.current) return;
    started.current = true;
    void auth.ingestProjectedSessionSnapshot({
      status: "signed-in",
      token: SIGN_IN_TOKEN,
      profile: {
        userId: VIEWER_ID,
        userName: "Layout Viewer",
        email: "layout@example.invalid",
        avatarUrl: null,
      },
      contextMetadata: { userId: VIEWER_ID, username: "Layout Viewer" },
      signedOutCause: null,
    });
  }, [auth]);
  const scrolls = HEIGHT_PX > 0;
  return (
    <div
      // As the Settings window's frame: the app's stylesheet paints it with the
      // surface every dialog has, over its own `bg-background`.
      data-slot={IN_WINDOW ? "dialog-content" : undefined}
      data-settings-panel-pane={scrolls ? "" : undefined}
      style={{
        width: WIDTH_PX,
        height: scrolls ? HEIGHT_PX : undefined,
        overflow: scrolls ? "auto" : undefined,
      }}
      className="bg-background text-foreground"
    >
      <ActivityTab environment={ENVIRONMENT} rows={[]} onOpen={noop} />
    </div>
  );
}

// The app's own text size, which its rem breakpoints follow: at the browser's
// default the table would stack at widths where the app shows its heads.
document.documentElement.style.fontSize = `${String(DEFAULT_UI_FONT_SIZE)}px`;

const queryClient = createPageQueryClient();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "skill-activity-narrow",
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
        <SignedInActivity />
      </FixtureProviders>
    </TestRouterProvider>
  );
}

mountFixturePage(Page);
