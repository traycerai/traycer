import { useEffect, useRef, type ReactNode } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { toast } from "sonner";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  SkillsRequestResult,
  SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { SkillsPage } from "@/components/settings/skill-store/skills-page";
import { Toaster } from "@/components/ui/sonner";
import { useHostBinding } from "@/lib/host";
import { ThemeProvider } from "@/providers/theme-provider";
import { armSkillReviewOpenIntent } from "@/stores/tabs/settings-open-intent-store";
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
 * WHERE THE KEYBOARD GOES WHEN A WINDOW OVER NEEDS APPROVAL CLOSES, in real
 * Chrome.
 *
 * The real `SkillsPage` inside a modal window, which stands for Settings: a
 * window that closes over it hands the keyboard to the whole of it unless the
 * page says where. Real focus is the claim; jsdom keeps it on a control that a
 * browser would drop it from.
 *
 * Three changes wait, listed newest first: `alpha` and `bravo`, ordinary ones, and
 * `imported-notes`, a repository's update to a skill the team has edited, which
 * is accepted only through "Replace & approve". `alpha`'s names nobody it is
 * for, and `bravo`'s would give the skill to everyone. The store settles whatever it is asked to.
 *
 * A fourth skill, `runbook`, has nothing waiting, so its dialog offers "Who gets
 * it", with two bots to narrow it to. After the window event `hold-writes`, a
 * write is answered only once `answer-writes` is sent; `hold-places` and
 * `answer-places` do the same for a search of those bots, whose words, as last
 * asked, stand on `<body data-places-asked>`.
 *
 * With `?many` there are 200 skills more, older than these, in a pane as the
 * Settings window has it. Each can be turned off; a mode set on one of them
 * makes it the newest, and a deleted one is gone.
 *
 * With `?crowded` a fifth skill waits, `crowded`: eight people changed it in
 * their own Personal, where each change counts already. With `?crowded=long`
 * their bots have long names, and the window event `ask-crowded-last` asks for
 * the review at the last of them, as the bell does.
 *
 * With `?notices` the app's `Toaster` is on the page, and the window event
 * `raise-notice` shows a notice that stays, as somebody else's `toast` would.
 * Skills can be added then, and `acme/skills` is found to hold one.
 *
 * SIGN-IN IS FAKED: the window's real `AuthService` is signed in with a token
 * the fixture's runner host accepts, and the runner host answers the store.
 */

const NOW = Date.now();
const NOTICES = new URLSearchParams(window.location.search).has("notices");
const MANY = new URLSearchParams(window.location.search).has("many");
const CROWDED = new URLSearchParams(window.location.search).get("crowded");
const MINUTE = 60_000;
const SIGN_IN_TOKEN = "skill-review-keyboard-token";
const VIEWER_ID = "user-viewer";
const ENVIRONMENT = {
  environmentId: "env-skill-review-keyboard",
  name: "Acme",
  personal: false,
} as const;
const OWNER = { kind: "team", name: "Acme" } as const;
const PLACES = [{ kind: "environment" }] as const;

/** A version with one file, whose text stands for its fingerprint too. */
function versionOf(version: string, name: string) {
  return {
    version,
    name,
    gone: false,
    places: PLACES,
    files: [{ path: "SKILL.md", sha256: `sha-${version} text` }],
  };
}

interface Waiting {
  readonly name: string;
  readonly minutesAgo: number;
  /** The repository the change comes from; null for a bot's own. */
  readonly source: string | null;
  readonly places: readonly object[];
}

const WAITING: readonly Waiting[] = [
  { name: "alpha", minutesAgo: 10, source: null, places: [] },
  {
    name: "bravo",
    minutesAgo: 20,
    source: null,
    places: [{ kind: "all_users" }],
  },
  {
    name: "imported-notes",
    minutesAgo: 30,
    source: "acme/kit",
    places: PLACES,
  },
];

const settled = new Set<string>();

function listedSkill(waiting: Waiting) {
  const { name, source } = waiting;
  return {
    skillId: name,
    owner: OWNER,
    mode: "supervised",
    reviewer: true,
    ...(source === null
      ? {}
      : { source: { kind: "repo", label: source, customized: true } }),
    shared: `${name}-ours`,
    inUse: {
      version: `${name}-ours`,
      name,
      description: `What ${name} does.`,
      places: PLACES,
      changedAt: NOW - 180 * MINUTE,
    },
    waiting: settled.has(name)
      ? []
      : [
          {
            version: `${name}-next`,
            environment: OWNER,
            gone: false,
            name,
            places: waiting.places,
            by:
              source === null
                ? { person: null, bot: { name: "Scribe" } }
                : { person: null, bot: null, source },
            reason: "",
            at: NOW - waiting.minutesAgo * MINUTE,
          },
        ],
  };
}

const PEOPLE =
  CROWDED === null
    ? []
    : ["Ada", "Ben", "Chidi", "Dana", "Eli", "Farah", "Gus", "Hana"];
const BOT_OF_EACH =
  CROWDED === "long" ? "bot for the release notes of every team" : "bot";

/** A skill that everyone's Personal has, changed by each of the `PEOPLE` in their own. */
function crowded() {
  const places = [{ kind: "all_users" }];
  return {
    skillId: "crowded",
    owner: OWNER,
    mode: "self_evolving",
    reviewer: true,
    shared: "crowded-ours",
    inUse: {
      version: "crowded-ours",
      name: "crowded",
      description: "What crowded does.",
      places,
      changedAt: NOW - 180 * MINUTE,
    },
    waiting: PEOPLE.map((person, index) => ({
      version: `crowded-${person}`,
      environment: { kind: "user", name: person },
      gone: false,
      name: "crowded",
      places,
      by: { person, bot: { name: `${person}'s ${BOT_OF_EACH}` } },
      reason: "Says when to stop.",
      at: NOW - (40 + index) * MINUTE,
    })),
  };
}

const RELEASE_BOT = {
  kind: "bot",
  taskId: "task-release",
  chatId: "chat-release",
  name: "Release bot",
} as const;

const REVIEW_BOT = {
  kind: "bot",
  taskId: "task-review",
  chatId: "chat-review",
  name: "Review bot",
} as const;

/** A search of places: the bots whose name holds the words asked. */
function placesAnswer(body: object): object {
  const words = "query" in body ? String(body.query) : "";
  return {
    rows: [RELEASE_BOT, REVIEW_BOT]
      .filter((bot) => bot.name.toLowerCase().includes(words))
      .map((bot) => ({ ...bot, environment: ENVIRONMENT })),
    nextCursor: null,
  };
}

/** Where `runbook` applies, and the version that says so; a write moves both. */
let runbookPlaces: readonly object[] = PLACES;
let runbookVersion = "runbook-v1";

function runbook() {
  return {
    skillId: "runbook",
    owner: OWNER,
    mode: "supervised",
    reviewer: true,
    shared: runbookVersion,
    inUse: {
      version: runbookVersion,
      name: "runbook",
      description: "What runbook does.",
      places: runbookPlaces,
      changedAt: NOW - 240 * MINUTE,
    },
    waiting: [],
  };
}

/** The mode last set on one of the many, and when. */
const modesSet = new Map<string, { mode: unknown; at: number }>();

function oneOfMany(index: number) {
  const name = `filler-${String(index).padStart(3, "0")}`;
  const set = modesSet.get(name);
  return {
    skillId: name,
    owner: OWNER,
    mode: set?.mode ?? "supervised",
    reviewer: true,
    shared: `${name}-v1`,
    inUse: {
      version: `${name}-v1`,
      name,
      description: "One of many.",
      places: PLACES,
      changedAt: set?.at ?? NOW - (300 + index) * MINUTE,
      on: true,
      mayTurn: true,
    },
    waiting: [],
  };
}

const MANY_SKILLS = MANY ? 200 : 0;

const VERSIONS = new Map(
  [
    ...WAITING.flatMap(({ name }) =>
      [`${name}-ours`, `${name}-next`].map((version) => ({ version, name })),
    ),
    ...["ours", ...PEOPLE].map((of) => ({
      version: `crowded-${of}`,
      name: "crowded",
    })),
  ].map(({ version, name }) => [version, versionOf(version, name)] as const),
);

/** A write is taken as asked: its skill no longer waits. */
function settle(operation: unknown): object {
  if (
    typeof operation !== "object" ||
    operation === null ||
    !("skillId" in operation)
  )
    throw new Error("A write names its skill.");
  const skillId = String(operation.skillId);
  if ("appliesTo" in operation) return place(operation.appliesTo);
  if ("kind" in operation && operation.kind === "turn" && "on" in operation)
    return { outcome: "turned", skillId, on: operation.on };
  // A decision on a waiting change carries a mode too.
  if (
    "kind" in operation &&
    operation.kind === "set_mode" &&
    "mode" in operation
  ) {
    modesSet.set(skillId, { mode: operation.mode, at: Date.now() });
    const { mode } = operation;
    return { outcome: "mode_set", skillId, mode, held: [], released: [] };
  }
  settled.add(skillId);
  return { outcome: "live", skillId, version: `${skillId}-settled` };
}

/** Takes where `runbook` is to apply: everyone, or the one bot. */
function place(appliesTo: unknown): object {
  if (
    typeof appliesTo !== "object" ||
    appliesTo === null ||
    !("kind" in appliesTo)
  )
    throw new Error("A place write says where the skill applies.");
  runbookPlaces =
    appliesTo.kind === "only" ? [RELEASE_BOT] : [{ kind: appliesTo.kind }];
  runbookVersion = "runbook-v2";
  return { outcome: "live", skillId: "runbook", version: runbookVersion };
}

/** What a scan of `acme/skills` finds. */
const FOUND = {
  outcome: "ok",
  source: {
    label: "acme/skills",
    owner: "acme",
    repo: "skills",
    refKind: "branch",
    ref: "main",
    commitSha: "4f2a9c1000000000000000000000000000000000",
    subpath: "",
  },
  truncated: false,
  mayPropose: true,
  skills: [
    {
      name: "deploy",
      description: "Instructions for deploy.",
      path: "skills/deploy",
      alreadyHere: false,
      reserved: false,
    },
  ],
  unreadable: [],
};

/** What the routes that nothing on the page changes answer. */
const FIXED: Partial<Record<SkillsRoute, object>> = {
  history: { versions: [] },
  deleted: { skills: [] },
  log: { readAt: NOW, seenUpTo: NOW, entries: [] },
  seen: { seenUpTo: NOW },
  "repository/list": { repositories: [] },
  "repository/scan": FOUND,
};

function answerTo(route: SkillsRoute, body: object): object {
  if (route === "list")
    return {
      reviewer: true,
      newSkillsMode: "supervised",
      skills: [
        ...WAITING.map(listedSkill),
        runbook(),
        ...(CROWDED !== null && !settled.has("crowded") ? [crowded()] : []),
        ...Array.from({ length: MANY_SKILLS }, (_, index) =>
          oneOfMany(index),
        ).filter(({ skillId }) => !settled.has(skillId)),
      ],
    };
  if (route === "version" && "version" in body) {
    const version = String(body.version);
    return version.startsWith("runbook-")
      ? versionOf(version, "runbook")
      : (VERSIONS.get(version) ?? {});
  }
  if (route === "places") return placesAnswer(body);
  if (route === "files" && "sha256" in body && Array.isArray(body.sha256))
    return {
      files: body.sha256.map((sha) => ({
        sha256: String(sha),
        content: btoa(String(sha).replace(/^sha-/, "")),
      })),
    };
  if (route === "write" && "operation" in body) return settle(body.operation);
  const fixed = FIXED[route];
  if (fixed !== undefined) return fixed;
  throw new Error(`The page does not ask for ${route}.`);
}

const baseUser = createAuthenticatedUserFixture(undefined);
const fixtureUser = createAuthenticatedUserFixture({
  user: { ...baseUser.user, id: VIEWER_ID },
});

/** While a route is held, a request to it waits for this before its answer. */
const held = new Map<SkillsRoute, PromiseWithResolvers<void>>();

/** `hold-<name>` holds `route`, and `answer-<name>` answers what it holds. */
function holdable(route: SkillsRoute, name: string): void {
  window.addEventListener(`hold-${name}`, () => {
    held.set(route, Promise.withResolvers<void>());
  });
  window.addEventListener(`answer-${name}`, () => {
    held.get(route)?.resolve();
    held.delete(route);
  });
}
holdable("write", "writes");
holdable("places", "places");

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
    if (route === "places" && "query" in body)
      document.body.dataset.placesAsked = String(body.query);
    return Promise.resolve(held.get(route)?.promise).then(() => ({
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
  { token: SIGN_IN_TOKEN, refreshToken: "skill-review-keyboard-refresh" },
  credentialsIdentityFromAuthenticatedUser(fixtureUser),
);

function SignedInSettings(): ReactNode {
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
        userName: "Keyboard Viewer",
        email: "keyboard@example.invalid",
        avatarUrl: null,
      },
      contextMetadata: { userId: VIEWER_ID, username: "Keyboard Viewer" },
      signedOutCause: null,
    });
  }, [auth]);
  return (
    <DialogPrimitive.Root open>
      <DialogPrimitive.Content
        aria-describedby={undefined}
        data-settings-panel-pane={MANY ? "" : undefined}
        className="h-safe-dvh overflow-auto bg-background p-4 text-foreground"
      >
        <DialogPrimitive.Title>Settings</DialogPrimitive.Title>
        <SkillsPage
          environment={ENVIRONMENT}
          canAdd={NOTICES}
          viewsOnly={false}
        />
      </DialogPrimitive.Content>
    </DialogPrimitive.Root>
  );
}

const queryClient = createPageQueryClient();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "skill-review-keyboard",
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
          <SignedInSettings />
          {NOTICES ? <Toaster /> : null}
        </ThemeProvider>
      </FixtureProviders>
    </TestRouterProvider>
  );
}

window.addEventListener("ask-crowded-last", () => {
  armSkillReviewOpenIntent({
    environmentId: ENVIRONMENT.environmentId,
    skillId: "crowded",
    opens: { kind: "review", version: "crowded-Hana" },
  });
});

window.addEventListener("raise-notice", () => {
  toast("Something else happened.", { duration: Infinity });
});

mountFixturePage(Page);
