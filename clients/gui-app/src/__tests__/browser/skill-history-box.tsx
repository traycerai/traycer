import { useEffect, useRef, type ReactNode } from "react";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  SkillsRequestResult,
  SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { HistoryChangeDialog } from "@/components/settings/skill-store/history-change-dialog";
import { historyEntries } from "@/components/settings/skill-store/history-entries";
import { useHostBinding } from "@/lib/host";
import { skillLogSchema } from "@/lib/skill-store/skill-store-answers";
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
 * THE BOX A ROW OF HISTORY OPENS, while what it shows is read, in real Chrome.
 *
 * The real `HistoryChangeDialog` on an edit of three files: `SKILL.md`, a much
 * longer one and a one-line one. `?view=deleted` is a deleted skill instead,
 * which has only the text before, and a Restore. Whether the box keeps its place and size as
 * the text arrives is layout, which jsdom does not do.
 *
 * NOTHING IS ANSWERED UNTIL THE SPEC SAYS SO, so that each state of the box is
 * on screen while it is measured. A `skills-release` event lets go of the
 * answers its `detail` names: `versions`, or a file by its path.
 *
 * SIGN-IN IS FAKED: the window's real `AuthService` is signed in with a token
 * the fixture's runner host accepts, and the runner host answers the store.
 */

const NOW = Date.now();
const MINUTE = 60_000;
const SIGN_IN_TOKEN = "skill-history-box-token";
const VIEWER_ID = "user-viewer";
const ENVIRONMENT_ID = "env-skill-history-box";
const DELETED = new URLSearchParams(window.location.search).has("view");

function lines(count: number, line: (index: number) => string): string {
  return Array.from({ length: count }, (_, index) => line(index + 1)).join(
    "\n",
  );
}

/** Each file's text in a version; every line differs between the two. */
const FILES: Readonly<Record<string, (version: string) => string>> = {
  "SKILL.md": (version) =>
    `# The entry file, ${version}\n\n${lines(20, (n) => `Step ${String(n)} of ${version}.\n`)}`,
  "references/long.md": (version) =>
    `# The long file, ${version}\n\n${lines(200, (n) => `Line ${String(n)} of ${version}.\n`)}`,
  "scripts/short.sh": (version) => `echo "the short file, ${version}"\n`,
};

/** A file's fingerprint says which version's text it is. */
function versionOf(version: string) {
  return {
    version,
    name: "release-notes",
    gone: false,
    places: [{ kind: "environment" }],
    files: Object.keys(FILES).map((path) => ({
      path,
      sha256: `${version}:${path}`,
    })),
  };
}

const gates = new Map<string, PromiseWithResolvers<void>>();

/** Resolved once the spec has let `key` go, also when it did so first. */
function gate(key: string): PromiseWithResolvers<void> {
  const made = gates.get(key) ?? Promise.withResolvers<void>();
  gates.set(key, made);
  return made;
}

window.addEventListener("skills-release", (event) => {
  if (event instanceof CustomEvent) gate(String(event.detail)).resolve();
});

async function answerTo(route: SkillsRoute, body: object): Promise<object> {
  if (route === "version" && "version" in body) {
    await gate("versions").promise;
    return versionOf(String(body.version));
  }
  if (route === "files" && "sha256" in body && Array.isArray(body.sha256)) {
    const asked = body.sha256.map((sha) => {
      const [version, path] = String(sha).split(":");
      return { sha256: String(sha), version, path };
    });
    await Promise.all(asked.map(({ path }) => gate(path).promise));
    return {
      files: asked.map(({ sha256, version, path }) => ({
        sha256,
        content: btoa(FILES[path](version)),
      })),
    };
  }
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

  override async skillsRequest(
    _bearerToken: string,
    route: SkillsRoute,
    body: object,
  ): Promise<SkillsRequestResult> {
    const answer = await answerTo(route, body);
    return { kind: "answered", status: 200, text: JSON.stringify(answer) };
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
  { token: SIGN_IN_TOKEN, refreshToken: "skill-history-box-refresh" },
  credentialsIdentityFromAuthenticatedUser(fixtureUser),
);

function noop(): void {
  // The box is only looked at.
}

/** The press whose row was opened, as `log` sends it. */
const LOG = skillLogSchema.parse({
  readAt: NOW,
  seenUpTo: NOW,
  entries: [
    {
      id: "press",
      at: NOW - 5 * MINUTE,
      by: { person: null, bot: { name: "Scribe" } },
      lines: [
        {
          about: "skill",
          skillId: "release-notes",
          name: "release-notes",
          owner: { kind: "team", name: "Acme" },
          happened: DELETED
            ? {
                kind: "deleted",
                before: "before",
                version: "gone",
                askedBy: null,
                undo: { state: "open", base: "gone", version: "before" },
              }
            : {
                kind: "changed",
                before: "before",
                version: "after",
                what: "text",
                places: null,
                restored: false,
              },
        },
      ],
    },
  ],
});
const [ENTRY] = historyEntries(LOG.entries, "Acme");

function SignedInBox(): ReactNode {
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
        userName: "Box Viewer",
        email: "box@example.invalid",
        avatarUrl: null,
      },
      contextMetadata: { userId: VIEWER_ID, username: "Box Viewer" },
      signedOutCause: null,
    });
  }, [auth]);
  return (
    <HistoryChangeDialog
      environmentId={ENVIRONMENT_ID}
      entry={ENTRY}
      openerOf={() => null}
      onClose={noop}
    />
  );
}

const queryClient = createPageQueryClient();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "skill-history-box",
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
          <SignedInBox />
        </ThemeProvider>
      </FixtureProviders>
    </TestRouterProvider>
  );
}

mountFixturePage(Page);
