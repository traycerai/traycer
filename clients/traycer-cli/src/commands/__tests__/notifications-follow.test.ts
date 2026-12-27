import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import { writeCredentialsFile } from "@traycer/protocol/config/credentials";
import { config } from "../../config";
import { resolveEndpoint } from "../../internal/host-rpc";
import {
  notificationRow,
  TITLES,
} from "../../internal/__tests__/notification-row-test-support";
import { disposeAndRemoveCredentialsDirectory } from "../../internal/__tests__/credentials-reserve-test-support";
import { CLI_ERROR_CODES as CODES, cliError } from "../../runner/errors";
import { createOutput } from "../../runner/output";
import type { CommandContext } from "../../runner/runner";
import { writeNotificationCursor } from "../../store/notification-cursors";
import { cliNotificationCursorsDir } from "../../store/paths";
import {
  buildNotificationsFollowCommand as build,
  type NotificationsFollowOpts,
} from "../notifications-follow";

interface FakeFeed {
  readonly url: string;
  frame(envelope: unknown): void;
  status(status: string, reason: unknown, retryCause: null): void;
}

/** What the fakes report, by name; each is awaitable before or after it happens. */
const fake = vi.hoisted(() => {
  const slots = new Map<string, PromiseWithResolvers<unknown>[]>();
  const counts = new Map<string, number>();
  const slot = (kind: string, name: string) => {
    const index = counts.get(kind + name) ?? 0;
    counts.set(kind + name, index + 1);
    const list = slots.get(name) ?? [];
    slots.set(name, list);
    return (list[index] ??= Promise.withResolvers());
  };
  const push = (name: string, value: unknown) =>
    slot("push", name).resolve(value);
  return {
    home: "",
    push,
    next: (name: string) => slot("next", name).promise,
    clear: () => (slots.clear(), counts.clear()),
    sleep: vi.fn(async (ms: number) => push("sleep", ms)),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
});

vi.mock("../../logger", () => ({
  createCliLogger: () => fake.logger,
  errorFromUnknown: (value: unknown) => value,
  noopLogger: fake.logger,
}));
vi.mock("../../../../shared/host-transport/ws-stream-client", () => ({
  WsStreamClient: vi.fn(function (options: {
    endpoint(): { websocketUrl: string };
  }) {
    const subscribe = () => {
      const feed = { url: options.endpoint().websocketUrl };
      fake.push("feed", feed);
      return {
        onServerFrame: (frame: unknown) => Object.assign(feed, { frame }),
        onStatusChange: (status: unknown) => Object.assign(feed, { status }),
        close: () => undefined,
      };
    };
    return { subscribe, close: () => undefined };
  }),
}));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => fake.home || actual.homedir() };
});
vi.mock("node:timers/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:timers/promises")>()),
  setTimeout: fake.sleep,
}));
vi.mock("../../internal/host-auth", () => ({
  resolveHostAuth: async () => ({
    token: "token",
    userId: "user",
    authnBaseUrl: "https://authn.example",
  }),
}));
vi.mock("../../host/pid-metadata", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/pid-metadata")>()),
  readHostPidMetadata: async () => null,
}));
vi.mock("../../internal/host-rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../internal/host-rpc")>()),
  resolveEndpoint: vi.fn(),
}));
vi.mock("../../store/notification-cursors", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../store/notification-cursors")>();
  const write = async (path: string, ids: ReadonlySet<string>) => {
    await actual.writeNotificationCursor(path, ids);
    fake.push("record", null);
  };
  return { ...actual, writeNotificationCursor: vi.fn(write) };
});

const OPTS: NotificationsFollowOpts = {
  kinds: [],
  categories: [],
  unread: false,
  includeOwnTask: false,
  cursor: null,
};
const ENDPOINT = { hostId: "host-1", websocketUrl: "ws://127.0.0.1:9999/rpc" };
const runtime: CommandContext["runtime"] = {
  json: false,
  quiet: false,
  noProgress: true,
  noBootstrap: true,
  nonInteractive: true,
  environment: "production",
  logger: fake.logger,
};
const ctx: CommandContext = {
  runtime,
  output: createOutput(runtime),
  progress: () => undefined,
};
const realConsole = { ...console };
let stdout = "";
let stderr = "";
let held: (() => void)[] | null = null;
let writeError: Error | null = null;
let stops: (() => Promise<unknown>)[] = [];

/** Starts the command; `stop` sends it the SIGTERM it listens for. */
function follow(opts: NotificationsFollowOpts) {
  const before = process.listeners("SIGTERM");
  const done = build(opts)(ctx);
  done.catch(() => undefined);
  const added = process.listeners("SIGTERM").filter((l) => !before.includes(l));
  const stop = () => {
    for (const listener of added) listener("SIGTERM");
    return done;
  };
  stops.push(stop);
  return { done, stop };
}

const nextFeed = async () => (await fake.next("feed")) as FakeFeed;
const redialed = () => fake.next("sleep").then(() => "dialed again");

function snapshot(feed: FakeFeed, rows: readonly unknown[]): void {
  const summary = { totalCount: 0, unreadCount: 0, attentionCount: 0 };
  feed.frame({
    kind: "snapshot",
    hasBinaryPayload: false,
    connectionState: "connected",
    version: 1,
    rows,
    summary,
  });
}

/** Rows named by letter, which is also their age; `a` is the Task `task-own`'s. */
function send(feed: FakeFeed, ids: string): void {
  snapshot(
    feed,
    [...ids].map((id) => {
      const epicId = id === "a" ? "task-own" : "task-1";
      return notificationRow(
        id,
        { updatedAt: id.charCodeAt(0), epicId },
        TITLES,
      );
    }),
  );
}

function printedIds(): string {
  const lines = stdout.split("\n").filter((line) => line.length > 0);
  return lines
    .map((line) => (JSON.parse(line) as { chatId: string }).chatId)
    .join("");
}

async function recordedIds(): Promise<unknown> {
  const dir = cliNotificationCursorsDir(config.environment);
  const files = await readdir(dir);
  expect(files).toHaveLength(1);
  const text = await readFile(join(dir, String(files[0])), "utf8");
  return (JSON.parse(text) as { entryIds: unknown }).entryIds;
}

const notRunning = () =>
  cliError({
    code: CODES.HOST_NOT_RUNNING,
    message: "not running",
    details: null,
    exitCode: 1,
  });

beforeEach(async () => {
  // This suite may itself run in an agent session or a Traycer shell.
  for (const name of [
    "AGENT_ID",
    "AGENT_SESSION_CAPABILITY",
    "EPIC_ID",
    "SHELL_ID",
    "SHELL_EPIC_ID",
  ])
    vi.stubEnv(`TRAYCER_${name}`, "");
  vi.clearAllMocks();
  fake.clear();
  fake.home = await mkdtemp(join(tmpdir(), "traycer-cli-follow-"));
  const user = { id: "user", email: "user@example.test", name: "User" };
  const stored = {
    token: "token",
    refreshToken: "made-up",
    savedAt: "2026-01-01T00:00:00.000Z",
    user,
  };
  await writeCredentialsFile(cliCredentialsPath(config.environment), stored, 0);
  const grant = {
    session_grant: "host-only-token",
    session_grant_expires_in: 3600,
  };
  vi.stubGlobal("fetch", async () => Response.json(grant));
  vi.mocked(resolveEndpoint).mockReset().mockResolvedValue(ENDPOINT);
  stdout = stderr = "";
  held = null;
  writeError = null;
  stops = [];
  vi.spyOn(process.stdout, "write").mockImplementation(
    (chunk, ...rest: unknown[]) => {
      stdout += String(chunk);
      const done = rest.at(-1);
      if (typeof done === "function") {
        if (writeError !== null) done(writeError);
        else if (held === null) done();
        else held.push(() => done());
      }
      fake.push("write", null);
      return true;
    },
  );
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
});

afterEach(async () => {
  writeError = null;
  for (const release of held ?? []) release();
  await Promise.allSettled(stops.map((stop) => stop()));
  Object.assign(console, realConsole);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  const dir = fake.home;
  fake.home = "";
  await disposeAndRemoveCredentialsDirectory(dir, []);
});

describe("notifications follow", () => {
  it("prints what each frame added, records it after stdout took it, and exits 0 on SIGTERM", async () => {
    vi.stubEnv("TRAYCER_SHELL_ID", "shell-1");
    const run = follow(OPTS);
    const feed = await nextFeed();
    send(feed, "b");
    await fake.next("record");
    expect(stdout).toBe("");

    held = [];
    send(feed, "cd");
    await fake.next("write");
    expect(writeNotificationCursor).toHaveBeenCalledTimes(1);
    expect(await recordedIds()).toEqual(["b"]);
    for (const release of held) release();
    held = null;
    await fake.next("record");
    expect(await recordedIds()).toEqual(["c", "d"]);

    send(feed, "cd");
    send(feed, "cde");
    await fake.next("record");
    expect(printedIds()).toBe("cde");
    await expect(run.stop()).resolves.toMatchObject({ exitCode: 0 });
  });

  it("prints a bot.service row and keeps following", async () => {
    vi.stubEnv("TRAYCER_SHELL_ID", "shell-1");
    const run = follow(OPTS);
    const feed = await nextFeed();
    send(feed, "");
    snapshot(feed, [
      notificationRow(
        "s",
        {
          kind: "bot.service",
          severity: "needs_action",
          outcome: null,
          resolvedAt: null,
          payload: {
            kind: "bot_service",
            epicId: "task-1",
            chatId: "s",
            chatTitle: "Triage bot",
            taskTitle: "Checkout flow",
            service: "slack",
            cause: "credits",
            account: null,
          },
        },
        TITLES,
      ),
    ]);

    const printed = fake.next("write").then(() => "printed");
    await expect(Promise.race([run.done, printed])).resolves.toBe("printed");
    expect(printedIds()).toBe("s");
  });

  it("ends on a line stdout could not take, without recording it or the ones behind it", async () => {
    vi.stubEnv("TRAYCER_SHELL_ID", "shell-1");
    const run = follow(OPTS);
    const feed = await nextFeed();
    send(feed, "b");
    await fake.next("record");

    writeError = new Error("ENOSPC: no space left on device, write");
    send(feed, "bc");
    send(feed, "bcd");

    const recorded = fake.next("record").then(() => "recorded");
    await expect(Promise.race([run.done, recorded])).rejects.toMatchObject({
      code: CODES.UNEXPECTED,
      message: expect.stringContaining("no space left on device"),
    });
    expect(await recordedIds()).toEqual(["b"]);
  });

  it("saves the record again on the next frame after a failed save", async () => {
    vi.stubEnv("TRAYCER_SHELL_ID", "shell-1");
    vi.mocked(writeNotificationCursor).mockRejectedValueOnce(
      new Error("disk full"),
    );
    fake.logger.warn.mockImplementationOnce(() =>
      fake.push("save failed", null),
    );
    follow(OPTS);
    const feed = await nextFeed();
    send(feed, "b");
    await fake.next("save failed");

    send(feed, "b");
    await fake.next("record");

    expect(await recordedIds()).toEqual(["b"]);
  });

  it.each([
    [false, "b"],
    [true, "ab"],
  ])(
    "prints the shell's own Task only when asked (%s)",
    async (includeOwnTask, ids) => {
      vi.stubEnv("TRAYCER_SHELL_EPIC_ID", "task-own");
      const run = follow({ ...OPTS, includeOwnTask });
      const feed = await nextFeed();
      send(feed, "");
      send(feed, "ab");
      await fake.next("write");
      await run.stop();

      expect(printedIds()).toBe(ids);
    },
  );

  it.each([
    {
      by: "its shell id",
      shells: ["shell-1", "shell-1"],
      names: [null, null],
      ids: "de",
    },
    {
      by: "--cursor, in a shell or out of one",
      shells: ["shell-1", ""],
      names: ["desk", "desk"],
      ids: "de",
    },
    {
      by: "nothing, so it starts from now",
      shells: ["", ""],
      names: [null, null],
      ids: "e",
    },
  ])("resumes a later run by $by", async ({ shells, names, ids }) => {
    vi.stubEnv("TRAYCER_SHELL_ID", shells[0]);
    const earlier = follow({ ...OPTS, cursor: names[0] ?? null });
    const first = await nextFeed();
    send(first, "b");
    send(first, "bc");
    await fake.next("write");
    await earlier.stop();
    stdout = "";

    vi.stubEnv("TRAYCER_SHELL_ID", shells[1]);
    const later = follow({ ...OPTS, cursor: names[1] ?? null });
    const feed = await nextFeed();
    send(feed, "bcd");
    send(feed, "bcde");
    for (let line = 0; line < ids.length; line += 1) await fake.next("write");
    await later.stop();

    expect(printedIds()).toBe(ids);
  });

  it("prints the setup notices and keeps following", async () => {
    const run = follow(OPTS);
    const feed = await nextFeed();
    send(feed, "");

    const environmentId = "env_00000000000000000000000000";
    snapshot(feed, [
      notificationRow(
        "sent",
        {
          updatedAt: 1,
          epicId: null,
          chatId: null,
          kind: "setup.proposal.sent",
          severity: "needs_action",
          outcome: "completed",
          payload: {
            kind: "setup_proposal_sent",
            environmentId,
            versionId: "version-1",
            actorName: "Ada",
            repositories: ["web"],
          },
        },
        TITLES,
      ),
      notificationRow(
        "failed",
        {
          updatedAt: 2,
          epicId: null,
          chatId: null,
          kind: "setup.image.failed",
          severity: "failure",
          outcome: "errored",
          payload: {
            kind: "setup_image_failed",
            environmentId,
            os: "linux",
            versionNumber: 4,
            origin: null,
          },
        },
        TITLES,
      ),
    ]);
    await Promise.race([fake.next("write"), run.done]);

    const lines = stdout
      .trimEnd()
      .split("\n")
      .map((line): unknown => JSON.parse(line));
    expect(lines).toMatchObject([
      {
        event: "setup.proposal.sent",
        category: "collaboration",
        body: "For web",
      },
      {
        event: "setup.image.failed",
        category: "task",
        body: "Setup v4 is saved, but its image did not build. Nothing has changed on any sand…",
      },
    ]);
    await expect(run.stop()).resolves.toMatchObject({ exitCode: 0 });
  });

  it("dials a dropped feed again at the host's new address, without a word", async () => {
    vi.mocked(resolveEndpoint).mockResolvedValueOnce({
      ...ENDPOINT,
      websocketUrl: "ws://127.0.0.1:1111/rpc",
    });
    console.warn = (line: string) => process.stderr.write(line);
    console.info = (line: string) => process.stdout.write(line);
    const run = follow(OPTS);
    const feed = await nextFeed();
    feed.status("open", null, null);
    send(feed, "b");

    console.warn("socket lost");
    console.info("reconnecting");
    feed.status("reconnecting", null, null);
    const next = await nextFeed();
    send(next, "bc");
    send(next, "bc");
    await fake.next("write");
    await run.stop();

    expect(fake.sleep.mock.calls.map(([ms]) => ms)).toEqual([500]);
    expect([feed.url, next.url]).toEqual([
      "ws://127.0.0.1:1111/rpc",
      ENDPOINT.websocketUrl,
    ]);
    expect(printedIds()).toBe("c");
    expect(stderr).toBe("");
  });

  it("refuses inside an agent session, naming the tool to use", async () => {
    vi.stubEnv("TRAYCER_AGENT_ID", "agent-1");

    await expect(follow(OPTS).done).rejects.toMatchObject({
      code: CODES.INVALID_ARGUMENT,
      message: expect.stringContaining("traycer_run_shell"),
    });
    expect(resolveEndpoint).not.toHaveBeenCalled();
  });

  const close =
    (code: string, incompatibleMethods: unknown) => (feed: FakeFeed) => {
      const details = {
        code,
        reason: "refused",
        incompatibleMethods,
        upgradeGuidance: null,
      };
      feed.status(
        "closed",
        { kind: "fatalError", signInVerdict: null, details },
        null,
      );
    };
  const missing = {
    method: "host.notifications.cloudFeed.subscribe",
    blocking: "host-missing-method",
  };

  it.each([
    [
      "an unknown method",
      close("STREAM_METHOD_NOT_FOUND", null),
      CODES.HOST_UNSUPPORTED,
    ],
    [
      "a method the host lacks",
      close("INCOMPATIBLE", [missing]),
      CODES.HOST_UNSUPPORTED,
    ],
    [
      "a row it cannot read",
      (feed: FakeFeed) => snapshot(feed, [{ entryId: "b" }]),
      CODES.HOST_INCOMPATIBLE,
    ],
  ])("ends on %s, without redialing", async (_name, refuse, code) => {
    // In a shell, a mere drop would be dialed again.
    vi.stubEnv("TRAYCER_SHELL_ID", "shell-1");
    const run = follow(OPTS);

    refuse(await nextFeed());

    await expect(Promise.race([run.done, redialed()])).rejects.toMatchObject({
      code,
    });
  });

  it("ends when no host is running outside a shell", async () => {
    vi.mocked(resolveEndpoint).mockRejectedValueOnce(notRunning());

    await expect(
      Promise.race([follow(OPTS).done, redialed()]),
    ).rejects.toMatchObject({
      code: CODES.HOST_NOT_RUNNING,
    });
  });

  it("waits for the host in a shell", async () => {
    vi.stubEnv("TRAYCER_SHELL_ID", "shell-1");
    vi.mocked(resolveEndpoint).mockRejectedValueOnce(notRunning());
    const run = follow(OPTS);

    const feed = await Promise.race([nextFeed(), run.done]);

    expect(feed).toMatchObject({ url: ENDPOINT.websocketUrl });
  });
});
