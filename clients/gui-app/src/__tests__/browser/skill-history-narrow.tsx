import { useEffect, useRef, type ReactNode } from "react";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  SkillsRequestResult,
  SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { HistoryTab } from "@/components/settings/skill-store/history-tab";
import { useKeptTables } from "@/components/settings/skill-store/use-kept-tables";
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
 * THE HISTORY TABLE AT A WIDE AND A NARROW WIDTH, in real Chrome.
 *
 * The real `HistoryTab` over changes and two pull requests, some by a bot with a
 * very long name, a repository's update, a declined deletion that names that
 * bot, so what happened wraps, an accepted change from someone other than the
 * admin, and a deleted skill that can be restored. Whether the columns sit under
 * their heads, a row stacks and nothing runs over, or a heading stays over its
 * rows, is layout, which jsdom does not do.
 * `?width=<px>` is the tab's width, `?extra=<n>` adds n changes to today and as
 * many to yesterday, `?height=<px>` puts the tab in a pane of that height, which
 * scrolls as the Settings window's does, and `?several` adds one press on two
 * skills, the first with a very long name.
 *
 * SIGN-IN IS FAKED, because this page is about layout: the window's real
 * `AuthService` is signed in with a token the fixture's runner host accepts,
 * and the runner host answers the read of what happened itself.
 */

// Noon, so that what happened minutes ago is still of today.
const NOW = new Date().setHours(12, 0, 0, 0);
const MINUTE = 60_000;
const DAY = 24 * 60;
const SIGN_IN_TOKEN = "skill-history-narrow-token";
const VIEWER_ID = "user-viewer";
const LONG_BOT_NAME =
  "Quarterly release notes and compliance documentation coordinator";
const ENVIRONMENT = {
  environmentId: "env-skill-history-narrow",
  name: "Acme",
  personal: false,
} as const;

const PARAMS = new URLSearchParams(window.location.search);
const WIDTH_PX = Number(PARAMS.get("width"));
const HEIGHT_PX = Number(PARAMS.get("height"));
const EXTRA = Number(PARAMS.get("extra"));
const SEVERAL = PARAMS.has("several");

const DANA = { person: "Dana", avatarUrl: null, bot: null };

const BOT = {
  person: null,
  bot: { chatId: null, name: LONG_BOT_NAME, appearance: null },
};

/** One press of the log, `minutes` ago, about one skill. */
function press(minutes: number, by: object, line: object) {
  return {
    id: `press-${String(minutes)}`,
    at: NOW - minutes * MINUTE,
    by,
    lines: [line],
  };
}

function skill(name: string, happened: object) {
  return {
    about: "skill",
    skillId: name,
    name,
    owner: { kind: "team", name: "Acme" },
    happened,
  };
}

/** A plain edit of a skill of its own. */
function edited(name: string, minutes: number) {
  return press(
    minutes,
    BOT,
    skill(name, {
      kind: "changed",
      before: `${name}-v1`,
      version: `${name}-v2`,
      what: "text",
      places: null,
      restored: false,
    }),
  );
}

function pullRequest(opened: {
  readonly minutes: number;
  readonly by: object;
  readonly name: string;
  readonly did: "raised" | "merged";
  readonly number: number;
}) {
  const { minutes, by, name, did, number } = opened;
  return press(minutes, by, {
    about: "pull_request",
    skillId: null,
    name,
    did,
    repository: "acme/skills",
    number,
    url: `https://github.com/acme/skills/pull/${String(number)}`,
  });
}

const EXTRA_PRESSES = Array.from({ length: EXTRA }, (_, index) => [
  edited(`new-skill-${String(index)}`, 6 + index / 4),
  edited(`earlier-skill-${String(index)}`, DAY + index),
]).flat();

const RELEASE = "release-notes-and-changelog-checklist";

/** One press on two skills: a search for the first names it "and 1 more". */
const SEVERAL_PRESSES = SEVERAL
  ? [
      {
        id: "press-several",
        at: NOW - 2 * MINUTE,
        by: DANA,
        lines: [
          skill("quarterly-compliance-release-notes-and-changelog-checklist", {
            kind: "turned",
            on: false,
          }),
          skill("triage-guide", { kind: "turned", on: false }),
        ],
      },
    ]
  : [];

/** The `log` answer, as the server sends it: newest first. */
const LOG = {
  readAt: NOW,
  seenUpTo: NOW,
  entries: [
    ...EXTRA_PRESSES,
    ...SEVERAL_PRESSES,
    press(
      5,
      BOT,
      skill(RELEASE, {
        kind: "changed",
        before: "release-v1",
        version: "release-v2",
        what: "both",
        places: [{ kind: "environment" }],
        restored: false,
      }),
    ),
    pullRequest({
      minutes: 60,
      by: BOT,
      name: "deploy-runbook",
      did: "merged",
      number: 1234,
    }),
    pullRequest({
      minutes: 90,
      by: {
        person: null,
        bot: { chatId: null, name: "Scribe", appearance: null },
      },
      name: "triage-steps",
      did: "raised",
      number: 7,
    }),
    press(
      100,
      { person: null, bot: null, source: "tinyforge/agent-skills" },
      skill("lint-rules", {
        kind: "updated",
        before: "lint-v1",
        version: "lint-v2",
        pullRequest: null,
      }),
    ),
    press(
      110,
      DANA,
      skill("old-runbook", {
        kind: "declined",
        asked: "removal",
        askedBy: BOT,
        before: "old-runbook-v1",
      }),
    ),
    press(
      120,
      DANA,
      skill("new-guide", {
        kind: "created",
        version: "new-guide-v1",
        on: true,
        mode: { mode: "supervised" },
        from: null,
      }),
    ),
    press(
      130,
      DANA,
      skill("on-call-guide", {
        kind: "accepted",
        asked: "change",
        askedBy: { person: "Mo Member", bot: null },
        before: "on-call-guide-v1",
        version: "on-call-guide-v2",
      }),
    ),
    press(
      140,
      DANA,
      skill("retired-checklist", {
        kind: "deleted",
        before: "retired-v1",
        version: "retired-gone",
        askedBy: null,
        undo: { state: "open", base: "retired-gone", version: "retired-v1" },
      }),
    ),
  ].sort((a, b) => b.at - a.at),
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

/** A runner host that accepts the fixture's sign-in and serves what happened. */
class HistoryRunnerHost extends MockRunnerHost {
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
    if (route === "log") return answered(LOG);
    if (route === "seen") return answered({ seenUpTo: NOW });
    return Promise.reject(new Error(`The page does not ask for ${route}.`));
  }
}

const runnerHost = new HistoryRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

await runnerHost.tokenStore.signIn(
  { token: SIGN_IN_TOKEN, refreshToken: "skill-history-narrow-refresh" },
  credentialsIdentityFromAuthenticatedUser(fixtureUser),
);

function noop(): void {
  // The table is only looked at.
}

function SignedInHistory(): ReactNode {
  const auth = useHostBinding()?.auth ?? null;
  const kept = useKeptTables();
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
      data-settings-panel-pane={scrolls ? "" : undefined}
      style={{
        width: WIDTH_PX,
        height: scrolls ? HEIGHT_PX : undefined,
        overflow: scrolls ? "auto" : undefined,
      }}
      className="bg-background text-foreground"
    >
      <HistoryTab
        kept={kept.history}
        environment={ENVIRONMENT}
        rows={[]}
        onOpen={noop}
        onSources={noop}
      />
    </div>
  );
}

// The app's own text size, which its rem breakpoints follow: at the browser's
// default the table would stack at widths where the app shows its heads.
document.documentElement.style.fontSize = `${String(DEFAULT_UI_FONT_SIZE)}px`;

const queryClient = createPageQueryClient();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "skill-history-narrow",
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
        <SignedInHistory />
      </FixtureProviders>
    </TestRouterProvider>
  );
}

mountFixturePage(Page);
