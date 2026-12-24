import { useEffect, useRef, type ReactNode } from "react";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  SkillsRequestResult,
  SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { SkillsPage } from "@/components/settings/skill-store/skills-page";
import { useHostBinding } from "@/lib/host";
import { ThemeProvider } from "@/providers/theme-provider";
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
 * A SKILL'S HISTORY ON A PHONE AND ON A WIDE WINDOW, in real Chrome.
 *
 * The real `SkillsPage` over two skills with two versions each: `six-files`,
 * whose row of files needs a phone's whole width, and `one-file`. The first
 * version is not the current one, so its entry offers "Restore this version".
 *
 * SIGN-IN IS FAKED: the window's real `AuthService` is signed in with a token
 * the fixture's runner host accepts, and the runner host answers the store.
 */

const NOW = Date.now();
const MINUTE = 60_000;
const SIGN_IN_TOKEN = "skill-history-phone-token";
const VIEWER_ID = "user-viewer";
const ENVIRONMENT = {
  environmentId: "env-skill-history-phone",
  name: "Acme",
  personal: false,
} as const;
const OWNER = { kind: "team", name: "Acme" } as const;
const PLACES = [{ kind: "environment" }] as const;

const FILES: Readonly<Record<string, readonly string[]>> = {
  "six-files": [
    "SKILL.md",
    "examples/weekly-summary.md",
    "references/review-checklist.md",
    "references/style-guide.md",
    "scripts/collect-changes.sh",
    "templates/release-notes.md",
  ],
  "one-file": ["SKILL.md"],
};

function listedSkill(name: string) {
  return {
    skillId: name,
    owner: OWNER,
    mode: "supervised",
    reviewer: true,
    shared: `${name}-v2`,
    inUse: {
      version: `${name}-v2`,
      name,
      description: `What ${name} does.`,
      places: PLACES,
      changedAt: NOW - 60 * MINUTE,
    },
    waiting: [],
  };
}

/** A file's text stands for its fingerprint too. */
function versionOf(version: string, name: string) {
  return {
    version,
    name,
    gone: false,
    places: PLACES,
    files: (FILES[name] ?? []).map((path) => ({
      path,
      sha256: `sha-${version} ${path}`,
    })),
  };
}

const VERSIONS = new Map(
  Object.keys(FILES).flatMap((name) =>
    [`${name}-v1`, `${name}-v2`].map(
      (version) => [version, versionOf(version, name)] as const,
    ),
  ),
);

function historyOf(name: string) {
  return {
    versions: [
      { id: "v1", reason: "First draft", hoursAgo: 2 },
      { id: "v2", reason: "Second draft", hoursAgo: 1 },
    ].map(({ id, reason, hoursAgo }) => ({
      version: `${name}-${id}`,
      by: { person: "Dana", bot: null },
      reason,
      at: NOW - hoursAgo * 60 * MINUTE,
      shared: true,
      settled: null,
    })),
  };
}

function answerTo(route: SkillsRoute, body: object): object {
  if (route === "list")
    return {
      reviewer: true,
      newSkillsMode: "supervised",
      skills: Object.keys(FILES).map(listedSkill),
    };
  if (route === "history" && "skillId" in body)
    return historyOf(String(body.skillId));
  if (route === "version" && "version" in body)
    return VERSIONS.get(String(body.version)) ?? {};
  if (route === "files" && "sha256" in body && Array.isArray(body.sha256))
    return {
      files: body.sha256.map((sha) => ({
        sha256: String(sha),
        content: btoa(String(sha).replace(/^sha-/, "")),
      })),
    };
  if (route === "deleted") return { skills: [] };
  if (route === "activity") return { readAt: NOW, seenUpTo: NOW, skills: [] };
  if (route === "seen") return { seenUpTo: NOW };
  throw new Error(`The page does not ask for ${route}.`);
}

const baseUser = createAuthenticatedUserFixture(undefined);
const fixtureUser = createAuthenticatedUserFixture({
  user: { ...baseUser.user, id: VIEWER_ID },
});

/** A runner host that accepts the fixture's sign-in and serves the store. */
class StoreRunnerHost extends MockRunnerHost {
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
    body: object,
  ): Promise<SkillsRequestResult> {
    return Promise.resolve().then(() => ({
      kind: "answered" as const,
      status: 200,
      text: JSON.stringify(answerTo(route, body)),
    }));
  }
}

const runnerHost = new StoreRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

await runnerHost.tokenStore.signIn(
  { token: SIGN_IN_TOKEN, refreshToken: "skill-history-phone-refresh" },
  credentialsIdentityFromAuthenticatedUser(fixtureUser),
);

function SignedInPage(): ReactNode {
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
        userName: "History Viewer",
        email: "history@example.invalid",
        avatarUrl: null,
      },
      contextMetadata: { userId: VIEWER_ID, username: "History Viewer" },
      signedOutCause: null,
    });
  }, [auth]);
  return (
    <div className="h-safe-dvh overflow-auto bg-background p-4 text-foreground">
      <SkillsPage environment={ENVIRONMENT} canAdd={false} viewsOnly={false} />
    </div>
  );
}

const queryClient = createPageQueryClient();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "skill-history-phone",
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
        <ThemeProvider>
          <SignedInPage />
        </ThemeProvider>
      </FixtureProviders>
    </TestRouterProvider>
  );
}

mountFixturePage(Page);
