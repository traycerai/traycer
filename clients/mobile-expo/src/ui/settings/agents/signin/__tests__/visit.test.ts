import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLocks } from "../../../../../native/locks";
import { ACCOUNT, TOKENS } from "../../../../auth/__tests__/fake-service";
import type { ConnectedConnector, VisitStep } from "../visit";
import {
  ENVIRONMENT_ID,
  fakeConnectors,
  GITHUB_ACCOUNT,
  INSTALL_KEY,
} from "./fake-connectors";

/** How the system's sign-in sheet ended: by a link, or closed by hand. */
type PageEnd =
  | { readonly type: "success"; readonly url: string }
  | { readonly type: "cancel" };

const phone = vi.hoisted(() => ({
  keychain: new Map<string, string>(),
  saved: new Map<string, string>(),
  /** The launch URL of every sign-in page opened. */
  pages: [] as string[],
  page: async (): Promise<PageEnd> => ({ type: "cancel" }),
}));

vi.mock("../../../../../native/diagnostics/record", () => ({
  recordStep: () => undefined,
  recordFailure: () => undefined,
}));
vi.mock("expo-secure-store", async () =>
  (await import("../../../../auth/__tests__/keychain")).secureStore(
    phone.keychain,
  ),
);
vi.mock("expo-web-browser", () => ({
  dismissAuthSession: () => undefined,
  openAuthSessionAsync: (url: string) => {
    phone.pages.push(url);
    return phone.page();
  },
}));
vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => undefined }),
  },
  Linking: {
    addEventListener: () => ({ remove: () => undefined }),
    getInitialURL: async () => null,
  },
  Platform: { OS: "ios", isPad: false, constants: {} },
}));
vi.mock("expo-network", () => ({
  NetworkStateType: { NONE: "NONE", UNKNOWN: "UNKNOWN" },
  getNetworkStateAsync: async () => ({ isConnected: true, type: "WIFI" }),
  addNetworkStateListener: () => ({ remove: () => undefined }),
}));
vi.mock("expo-file-system", () => ({
  Paths: { bundle: "" },
  File: class {
    readonly exists = false;
  },
}));
vi.mock("expo-notifications", () => ({
  IosAuthorizationStatus: { PROVISIONAL: 3, EPHEMERAL: 4 },
  getPermissionsAsync: async () => ({ granted: false, status: "denied" }),
  addPushTokenListener: () => ({ remove: () => undefined }),
  addNotificationResponseReceivedListener: () => ({ remove: () => undefined }),
  getLastNotificationResponse: () => null,
  getPresentedNotificationsAsync: async () => [],
  setBadgeCountAsync: async () => true,
}));
vi.mock("expo-application", () => ({}));
vi.mock("expo-haptics", () => ({}));
vi.mock("expo-sharing", () => ({}));
vi.mock("expo-clipboard", () => ({}));
// The real one draws with native views.
vi.mock("../../../../shell/toast", () => ({ toast: () => undefined }));

// Each case loads the whole sign-in stack again, which outlasts the default
// on a busy machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let service = fakeConnectors();
/** Ends the case's visit and sign-in. */
let leave = async (): Promise<void> => undefined;

beforeEach(() => {
  phone.keychain.clear();
  phone.saved.clear();
  phone.pages.length = 0;
  phone.page = async () => ({ type: "cancel" });
  service = fakeConnectors();
  const localStorage = {
    getItem: (key: string) => phone.saved.get(key) ?? null,
    setItem: (key: string, value: string) => phone.saved.set(key, value),
    removeItem: (key: string) => phone.saved.delete(key),
    key: (index: number) => [...phone.saved.keys()][index] ?? null,
    get length() {
      return phone.saved.size;
    },
  };
  vi.stubGlobal("localStorage", localStorage);
  // The shared code's browser globals, which Node lacks.
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("addEventListener", () => undefined);
  vi.stubGlobal("removeEventListener", () => undefined);
  vi.stubGlobal("navigator", { locks: createLocks() });
  vi.stubGlobal("fetch", service.fetch);
});

afterEach(async () => {
  await leave();
  vi.unstubAllGlobals();
});

/** The link the service's page returns with for the newest attempt. */
function returnLink(): PageEnd {
  const attemptId = service.attempts.at(-1) ?? "";
  const bytes = Buffer.concat([
    Buffer.from(attemptId.replaceAll("-", ""), "hex"),
    Buffer.alloc(32, 7),
  ]);
  return {
    type: "success",
    url: `traycer-staging://connector/return#${bytes.toString("base64url")}`,
  };
}

/** A freshly launched, signed-in app with one press of Connect under way. */
async function press(
  catalogueId: "discord" | "github" | "slack",
  reconnect: boolean,
) {
  vi.resetModules();
  const session = await import("../../../../auth/session");
  const { ConnectorVisit } = await import("../visit");
  const broker =
    await import("@/components/settings/environment/connector-return-broker");
  const becomes = (kind: string) =>
    vi.waitFor(() => expect(session.currentSession().kind).toBe(kind), 30_000);
  session.startSession();
  await becomes("signed-out");
  await session.runnerHost.tokenStore.signIn(TOKENS, ACCOUNT);
  await becomes("signed-in");

  const answers: (ConnectedConnector | null)[] = [];
  let settle: (answer: ConnectedConnector | null) => void = () => undefined;
  const answer = new Promise<ConnectedConnector | null>((resolve) => {
    settle = resolve;
  });
  const visit = new ConnectorVisit(
    {
      environmentId: ENVIRONMENT_ID,
      catalogueId,
      name: catalogueId,
      remote: null,
      reconnect,
    },
    (value) => {
      answers.push(value);
      settle(value);
    },
  );
  leave = async () => {
    visit.close();
    await session.signOut();
  };
  /** Resolves with the first step, present or future, that `wanted` accepts. */
  const reaches = (wanted: (step: VisitStep) => boolean) =>
    new Promise<VisitStep>((resolve) => {
      const check = () => {
        if (!wanted(visit.get())) return;
        unsubscribe();
        resolve(visit.get());
      };
      const unsubscribe = visit.subscribe(check);
      check();
    });
  void visit.start();
  return { session, broker, visit, answer, answers, reaches };
}

const DISCORD_ANSWER = { installKey: INSTALL_KEY, github: null };

it("answers with the install key when the page returns by link", async () => {
  phone.page = async () => returnLink();

  const { answer } = await press("discord", false);

  expect(await answer).toEqual(DISCORD_ANSWER);
  expect(phone.pages).toHaveLength(1);
});

it("answers with the install key when the person closes a page the service had connected", async () => {
  service.status = () => service.connectDiscord();

  const { answer } = await press("discord", false);

  expect(await answer).toEqual(DISCORD_ANSWER);
  expect(phone.pages).toHaveLength(1);
});

it("answers null and cancels the attempt when the person closes the page and then the sheet", async () => {
  const { visit, answer, answers } = await press("discord", false);
  // The closed page is followed by a read that finds the attempt still open.
  await service.received("status");
  expect(answers).toEqual([]);

  visit.close();

  expect(await answer).toBeNull();
  expect((await service.received("cancel")).key).toBe(service.attempts[0]);
});

it("shows a refusal without answering, and connects when started again", async () => {
  phone.page = async () => returnLink();
  service.redeem = () => ({
    kind: "refused",
    code: "connector_denied",
    reason: "access_denied",
  });
  const { visit, answer, answers, reaches } = await press("discord", false);

  await reaches((step) => step.kind === "failed");
  expect(answers).toEqual([]);

  service.redeem = () => service.connectDiscord();
  void visit.start();

  expect(await answer).toEqual(DISCORD_ANSWER);
  expect(phone.pages).toHaveLength(2);
});

it("opens a second page when a refused page asks to try again", async () => {
  // The first page was refused and offers Try again; the second one returns.
  phone.page = async () =>
    phone.pages.length === 1
      ? {
          type: "success",
          url: `traycer-staging://connector/retry#${service.attempts[0]}`,
        }
      : returnLink();
  service.status = (attemptId) =>
    attemptId === service.attempts[0]
      ? { kind: "refused", code: "connector_denied", reason: "access_denied" }
      : { kind: "waiting" };

  const { answer } = await press("discord", false);

  expect(await answer).toEqual(DISCORD_ANSWER);
  expect(phone.pages).toHaveLength(2);
  expect(new Set(service.attempts).size).toBe(2);
});

it("stops for a GitHub account choice and answers with the chosen account", async () => {
  phone.page = async () => returnLink();
  service.redeem = () => ({
    kind: "choose-github",
    candidates: [
      {
        installationId: "111",
        accountLogin: "example-org",
        accountType: "Organization",
      },
      {
        installationId: "222",
        accountLogin: "other-example-org",
        accountType: "Organization",
      },
    ],
    allowAnother: true,
  });
  const { broker, answer, answers, reaches } = await press("github", false);

  const step = await reaches(
    (next) =>
      next.kind === "attempt" &&
      next.view.state.kind === "choose-github" &&
      !next.view.busy,
  );
  expect(answers).toEqual([]);
  if (step.kind !== "attempt") throw new Error("No attempt to choose on.");
  broker
    .returnActions(step.view)
    .submit({ kind: "github", installationId: "111" });

  expect(await answer).toMatchObject({
    installKey: GITHUB_ACCOUNT.installKey,
    github: { installKey: GITHUB_ACCOUNT.installKey },
  });
  expect((await service.received("choose")).body).toMatchObject({
    choice: { kind: "github", installationId: "111" },
  });
});

it("reopens a connected service's page and answers once its install is renewed", async () => {
  phone.page = async () => returnLink();
  service.redeem = () => service.reconnectSlack();

  const { answer } = await press("slack", true);

  expect(await answer).toEqual({ installKey: INSTALL_KEY, github: null });
  expect(phone.pages).toHaveLength(1);
});

it("answers null when a reconnect is cancelled and the install is unchanged", async () => {
  phone.page = async () => returnLink();
  service.redeem = () => ({ kind: "cancelled" });

  const { answer } = await press("slack", true);

  expect(await answer).toBeNull();
  expect(phone.pages).toHaveLength(1);
});

it("answers null and closes when the person signs out half way", async () => {
  const { session, visit, answer } = await press("discord", false);
  await service.received("status");

  await session.signOut();

  expect(await answer).toBeNull();
  expect(visit.get()).toEqual({ kind: "closed" });
});
