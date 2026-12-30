import "./start-thread-stubs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  BOT_ID,
  OWNER_ID,
  TASK_ID,
  THREAD_ID,
  boot,
  chatRow,
  installStartThreadLifecycle,
  type App,
} from "./start-thread-harness";

// What `/side` says on a team's bot the task's list lacks: a computer from
// before a team's bot was every member's never lists one a teammate started.

const NOT_LISTED =
  "This bot isn't in the task's list yet. Try again in a moment.";
const PRO_IS_OLDER =
  "Pro runs an older Traycer. Update it in Settings → Hosts to start a thread on this bot.";

/** This app's own version; a case sets it. */
const world = vi.hoisted(() => ({ appVersion: null as string | null }));

vi.mock("@/lib/app-version", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-version")>()),
  getClientAppVersion: (): string | null => world.appVersion,
}));

beforeEach(() => {
  world.appVersion = "2.0.1-staging.715.g355d280";
});

installStartThreadLifecycle();

function cloudRow(
  chatId: string,
  overrides: Partial<CloudChatSummaryV14>,
): CloudChatSummaryV14 {
  return {
    identity: { taskId: TASK_ID, chatId, ownerUserId: "env_team" },
    ownerHostId: "team-sandbox",
    title: "",
    createdAt: 1,
    visibility: "private",
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    chatKind: "bot",
    ...overrides,
  };
}

/** The task's computer "Pro" reports `version` and lists `rows` of the team's. */
async function serveFromPro(
  app: App,
  version: string | null,
  rows: ReadonlyArray<CloudChatSummaryV14>,
): Promise<void> {
  const [
    { installHostConnectionRegistrySource },
    { queryClient },
    { cloudChatListQueryKey },
  ] = await Promise.all([
    import("@traycer-clients/shared/host-client/host-connection-registry"),
    import("@/lib/query-client"),
    import("@/lib/chats/cloud-chat-list-cache"),
  ]);
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) =>
        hostId === app.taskHostId
          ? { ...mockRemoteHostEntry, hostId, label: "Pro", version }
          : null,
      onDirectoryChanged: () => ({ dispose: () => undefined }),
    },
    leases: null,
  });
  queryClient.setQueryData(
    cloudChatListQueryKey({
      hostId: app.taskHostId,
      viewerUserId: OWNER_ID,
      taskId: TASK_ID,
    }),
    { chats: rows },
  );
}

function refusalOf(app: App, chatId: string): string | null {
  const side = app.teamSideConversationOf(chatId, app.taskHostId);
  return side.kind === "refused" ? side.message : null;
}

describe("a team's bot the task's list lacks", () => {
  it.each(["2.0.0", "2.0.1-staging.710.g4e3f697"])(
    "names the computer to update while it runs %s and calls the bot its starter's",
    async (version) => {
      const app = await boot();
      app.putRows([
        (hostId) =>
          chatRow(
            BOT_ID,
            { ownerUserId: "env_team", origin: "foreign" },
            hostId,
          ),
      ]);
      await serveFromPro(app, version, [cloudRow(BOT_ID, {})]);

      expect(refusalOf(app, BOT_ID)).toBe(PRO_IS_OLDER);
      expect(app.loadingSideConversationOf(BOT_ID, app.taskHostId)).toEqual({
        kind: "refused",
        message: PRO_IS_OLDER,
      });
    },
  );

  it("names it from the person's own thread of such a bot too", async () => {
    const app = await boot();
    await serveFromPro(app, "2.0.0", [
      cloudRow(BOT_ID, {}),
      cloudRow(THREAD_ID, {
        chatKind: "thread",
        threadOf: BOT_ID,
        parentChatId: BOT_ID,
        isOwnedByViewer: true,
      }),
    ]);

    expect(refusalOf(app, THREAD_ID)).toBe(PRO_IS_OLDER);
  });

  it.each([
    ["this app's version", "2.0.1-staging.715.g355d280"],
    ["a newer version", "2.0.1"],
    ["no version", null],
  ])(
    "may only be late on a computer that reports %s",
    async (_what, version) => {
      const app = await boot();
      await serveFromPro(app, version, [cloudRow(BOT_ID, {})]);

      expect(refusalOf(app, BOT_ID)).toBe(NOT_LISTED);
    },
  );

  it("may only be late while the app knows no version of its own", async () => {
    world.appVersion = null;
    const app = await boot();
    await serveFromPro(app, "2.0.0", [cloudRow(BOT_ID, {})]);

    expect(refusalOf(app, BOT_ID)).toBe(NOT_LISTED);
  });

  it("may only be late on an older computer that calls it the person's or does not list it", async () => {
    const app = await boot();
    await serveFromPro(app, "2.0.0", [
      cloudRow(BOT_ID, { isOwnedByViewer: true }),
    ]);

    expect(refusalOf(app, BOT_ID)).toBe(NOT_LISTED);
    expect(refusalOf(app, "just-made")).toBe(NOT_LISTED);
  });
});
