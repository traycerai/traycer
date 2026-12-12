import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AMBER_LOOK,
  BLUE_LOOK,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-looks";
import {
  BOT,
  DISABLED_SLACK,
  EDITABLE,
  ENABLED_SLACK,
  STAMP,
  buttonNamed,
  createPublisher,
  createServer,
  mount,
  opsOf,
  sectionLoaded,
  signIn,
  signOut,
  stagedPicture,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  keepBotPicture,
  keptBotPictures,
  type KeptBotPicture,
} from "@/hooks/bot-connectors/bot-avatar-pending";
import type {
  BotAvatarPublisher,
  BotAvatarStep,
  BotPictureRead,
  StagedBotPicture,
} from "@/hooks/bot-connectors/bot-avatar-sync";
import { botAvatarPendingKey } from "@/lib/persist";
import { mascotPng } from "@/lib/task-bots/mascot-png";

type StageStep = BotAvatarStep<StagedBotPicture>;
type CommitStep = BotAvatarStep<null>;
type ReadStep = BotAvatarStep<BotPictureRead>;

function stageRetry(): Promise<StageStep> {
  return Promise.resolve({ kind: "retry" });
}

function stageRefused(): Promise<StageStep> {
  return Promise.resolve({ kind: "refused" });
}

/** A stage that answers `staged` once `gate` is released. */
function stageHeld(
  gate: Promise<void>,
  staged: StagedBotPicture,
): () => Promise<StageStep> {
  return () => gate.then((): StageStep => ({ kind: "done", value: staged }));
}

function commitRetry(): Promise<CommitStep> {
  return Promise.resolve({ kind: "retry" });
}

function commitStale(): Promise<CommitStep> {
  return Promise.resolve({ kind: "stale" });
}

function commitRefused(): Promise<CommitStep> {
  return Promise.resolve({ kind: "refused" });
}

function commitHeld(gate: Promise<void>): () => Promise<CommitStep> {
  return () => gate.then((): CommitStep => ({ kind: "done", value: null }));
}

function commitLost(): Promise<CommitStep> {
  return Promise.reject(new Error("the answer was lost"));
}

function readAnswer(value: BotPictureRead): () => Promise<ReadStep> {
  return () => Promise.resolve({ kind: "done", value });
}

/** A read that answers `value` once `gate` is released. */
function readHeld(
  gate: Promise<void>,
  value: BotPictureRead,
): () => Promise<ReadStep> {
  return () => gate.then((): ReadStep => ({ kind: "done", value }));
}

/** A gate nothing releases: the step is on its way when the app goes away. */
function never(): Promise<void> {
  return new Promise<void>(() => undefined);
}

function audienceReads(server: Server): number {
  return opsOf(server, "audience.get").length;
}

/** The pictures kept for user-1, as the next run would find them. */
function kept(): readonly KeptBotPicture[] {
  return keptBotPictures("user-1");
}

/**
 * A first run: the section loads, then Connect publishes the saved mascot.
 * The audience read has answered before Connect, so the look is saved against
 * a known version, and the Connect's own refresh of the reads has answered.
 */
async function connectOnFirstRun(
  server: Server,
  publisher: BotAvatarPublisher,
): Promise<void> {
  const user = newUser();
  mount(server, { ...EDITABLE, publisher });
  await sectionLoaded();
  await waitFor(() => {
    expect(audienceReads(server)).toBe(1);
  });
  await advance(0);
  await user.click(buttonNamed("Connect"));
  await screen.findByText("Connected");
  // The Connect's own refresh; a commit that lands at once refreshes again.
  await waitFor(() => {
    expect(audienceReads(server)).toBeGreaterThanOrEqual(2);
  });
}

/** A reload: the page goes away and comes back with a new avatar wire. */
function reload(server: Server, publisher: BotAvatarPublisher): void {
  cleanup();
  mount(server, { ...EDITABLE, publisher });
}

/** Moves the clock, and lets what it wakes run. */
async function advance(milliseconds: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

function newUser(): UserEvent {
  return userEvent.setup({
    advanceTimers: (milliseconds) => vi.advanceTimersByTime(milliseconds),
  });
}

/** Every wait a picture's step is given: 1s, 4s, 15s and 60s, then it stops. */
async function waitOutEveryRetry(): Promise<void> {
  await advance(1_100);
  await advance(4_100);
  await advance(15_100);
  await advance(60_100);
}

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  signOut();
});

describe("a Connect that publishes the bot's picture", () => {
  it("stages the saved mascot for the bot's key, then commits what the stage answered", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const avatar = createPublisher();
    const user = newUser();
    mount(server, { ...EDITABLE, publisher: avatar.publisher });

    await sectionLoaded();
    await user.click(buttonNamed("Connect"));

    await waitFor(() => {
      expect(avatar.commits).toHaveLength(1);
    });
    expect(avatar.stages).toEqual([{ bot: BOT, png: mascotPng(BLUE_LOOK) }]);
    expect(avatar.commits).toEqual([{ bot: BOT, staged: stagedPicture(1) }]);
  });

  it("reads the audience again once the picture is committed, and not after the stage alone", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({ channels: [DISABLED_SLACK] });
    const avatar = createPublisher();
    avatar.commitScript.push(commitHeld(gate.promise));
    const user = newUser();
    mount(server, { ...EDITABLE, publisher: avatar.publisher });

    await sectionLoaded();
    await waitFor(() => {
      expect(opsOf(server, "audience.get")).toHaveLength(1);
    });
    await user.click(buttonNamed("Connect"));
    await waitFor(() => {
      expect(avatar.commits).toHaveLength(1);
    });
    // The Connect itself asks every read of the bot again, once.
    await waitFor(() => {
      expect(opsOf(server, "audience.get")).toHaveLength(2);
    });
    await advance(1_000);
    expect(opsOf(server, "audience.get")).toHaveLength(2);
    gate.resolve();

    await waitFor(() => {
      expect(opsOf(server, "audience.get")).toHaveLength(3);
    });
  });

  it("does not read the audience again for a commit the server refused, and does not ask again", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const avatar = createPublisher();
    avatar.commitScript.push(commitRefused);
    const user = newUser();
    mount(server, { ...EDITABLE, publisher: avatar.publisher });

    await sectionLoaded();
    await waitFor(() => {
      expect(opsOf(server, "audience.get")).toHaveLength(1);
    });
    await user.click(buttonNamed("Connect"));
    await waitFor(() => {
      expect(avatar.commits).toHaveLength(1);
    });
    await screen.findByText("Connected");
    // The Connect itself asks every read of the bot again, once.
    await waitFor(() => {
      expect(opsOf(server, "audience.get")).toHaveLength(2);
    });
    await advance(120_000);

    expect(opsOf(server, "audience.get")).toHaveLength(2);
    expect(avatar.commits).toHaveLength(1);
  });

  it("sends nothing while no avatar wire is provided", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const unprovided = createPublisher();
    const user = newUser();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.click(buttonNamed("Connect"));

    await screen.findByText("Connected");
    expect(unprovided.stages).toEqual([]);
    expect(unprovided.commits).toEqual([]);
  });
});

describe("a picture whose step is not answered at once", () => {
  it("asks the stage again after a second, with the same picture", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const avatar = createPublisher();
    avatar.stageScript.push(stageRetry);
    const user = newUser();
    mount(server, { ...EDITABLE, publisher: avatar.publisher });

    await sectionLoaded();
    await user.click(buttonNamed("Connect"));
    await waitFor(() => {
      expect(avatar.stages).toHaveLength(1);
    });
    await advance(900);
    expect(avatar.stages).toHaveLength(1);
    await advance(200);

    await waitFor(() => {
      expect(avatar.commits).toHaveLength(1);
    });
    expect(avatar.stages).toEqual([
      { bot: BOT, png: mascotPng(BLUE_LOOK) },
      { bot: BOT, png: mascotPng(BLUE_LOOK) },
    ]);
    expect(avatar.commits).toEqual([{ bot: BOT, staged: stagedPicture(2) }]);
  });

  it("asks the commit again with the picture and revision it was staged with, and stages nothing more", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const avatar = createPublisher();
    avatar.commitScript.push(commitRetry);
    const user = newUser();
    mount(server, { ...EDITABLE, publisher: avatar.publisher });

    await sectionLoaded();
    await user.click(buttonNamed("Connect"));
    await waitFor(() => {
      expect(avatar.commits).toHaveLength(1);
    });
    await advance(900);
    expect(avatar.commits).toHaveLength(1);
    await advance(200);

    await waitFor(() => {
      expect(avatar.commits).toHaveLength(2);
    });
    expect(avatar.stages).toHaveLength(1);
    expect(avatar.commits).toEqual([
      { bot: BOT, staged: stagedPicture(1) },
      { bot: BOT, staged: stagedPicture(1) },
    ]);
  });

  it("stages the picture again after a stale commit, and commits only the new one", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const avatar = createPublisher();
    avatar.commitScript.push(commitStale);
    const user = newUser();
    mount(server, { ...EDITABLE, publisher: avatar.publisher });

    await sectionLoaded();
    await user.click(buttonNamed("Connect"));
    await waitFor(() => {
      expect(avatar.commits).toHaveLength(1);
    });
    await advance(900);
    expect(avatar.stages).toHaveLength(1);
    await advance(200);

    await waitFor(() => {
      expect(avatar.commits).toHaveLength(2);
    });
    expect(avatar.stages).toHaveLength(2);
    expect(avatar.commits).toEqual([
      { bot: BOT, staged: stagedPicture(1) },
      { bot: BOT, staged: stagedPicture(2) },
    ]);
    await advance(120_000);
    expect(avatar.commits).toHaveLength(2);
  });

  it("stops for good at a refusal", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const avatar = createPublisher();
    avatar.stageScript.push(stageRefused);
    const user = newUser();
    mount(server, { ...EDITABLE, publisher: avatar.publisher });

    await sectionLoaded();
    await user.click(buttonNamed("Connect"));
    await waitFor(() => {
      expect(avatar.stages).toHaveLength(1);
    });
    await advance(120_000);

    expect(avatar.stages).toHaveLength(1);
    expect(avatar.commits).toEqual([]);
  });

  it("makes no further call once the same person has signed in again", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const avatar = createPublisher();
    avatar.stageScript.push(stageRetry);
    const user = newUser();
    mount(server, { ...EDITABLE, publisher: avatar.publisher });

    await sectionLoaded();
    await user.click(buttonNamed("Connect"));
    await waitFor(() => {
      expect(avatar.stages).toHaveLength(1);
    });
    signOut();
    signIn("user-1");
    await advance(120_000);

    expect(avatar.stages).toHaveLength(1);
    expect(avatar.commits).toEqual([]);
  });

  it("starts the waits over when the same picture is asked for again", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const avatar = createPublisher();
    avatar.stageScript.push(stageRetry, stageRetry);
    const user = newUser();
    mount(server, { ...EDITABLE, publisher: avatar.publisher });

    await sectionLoaded();
    await user.click(buttonNamed("Connect"));
    await screen.findByText("Connected");
    await waitFor(() => {
      expect(avatar.stages).toHaveLength(1);
    });
    await user.click(buttonNamed("Mascot saved: blue"));
    expect(avatar.stages).toHaveLength(1);
    await advance(1_100);
    expect(avatar.stages).toHaveLength(2);
    await advance(1_100);

    await waitFor(() => {
      expect(avatar.commits).toHaveLength(1);
    });
    expect(avatar.stages).toHaveLength(3);
  });

  it("keeps the staged picture when the same look is saved while its commit is on its way", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({ channels: [DISABLED_SLACK] });
    const avatar = createPublisher();
    avatar.commitScript.push(commitHeld(gate.promise));
    const user = newUser();
    mount(server, { ...EDITABLE, publisher: avatar.publisher });

    await sectionLoaded();
    await user.click(buttonNamed("Connect"));
    await screen.findByText("Connected");
    await waitFor(() => {
      expect(avatar.commits).toHaveLength(1);
    });
    await user.click(buttonNamed("Mascot saved: blue"));
    gate.resolve();
    await advance(5_000);

    expect(avatar.stages).toHaveLength(1);
    expect(avatar.commits).toEqual([{ bot: BOT, staged: stagedPicture(1) }]);
  });

  it("resumes a stage that ran out of retries when the same look is saved again", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const avatar = createPublisher();
    avatar.stageScript.push(
      stageRetry,
      stageRetry,
      stageRetry,
      stageRetry,
      stageRetry,
    );
    const user = newUser();
    mount(server, { ...EDITABLE, publisher: avatar.publisher });

    await sectionLoaded();
    await user.click(buttonNamed("Connect"));
    await screen.findByText("Connected");
    await waitFor(() => {
      expect(avatar.stages).toHaveLength(1);
    });
    await waitOutEveryRetry();
    expect(avatar.stages).toHaveLength(5);
    await advance(120_000);
    expect(avatar.stages).toHaveLength(5);
    expect(avatar.commits).toEqual([]);
    await user.click(buttonNamed("Mascot saved: blue"));

    await waitFor(() => {
      expect(avatar.commits).toHaveLength(1);
    });
    expect(avatar.stages).toHaveLength(6);
    expect(avatar.stages[5].png).toEqual(mascotPng(BLUE_LOOK));
    expect(avatar.commits).toEqual([{ bot: BOT, staged: stagedPicture(6) }]);
  });

  it("resumes a commit that ran out of retries with the staged picture it holds, without staging again", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const avatar = createPublisher();
    avatar.commitScript.push(
      commitRetry,
      commitRetry,
      commitRetry,
      commitRetry,
      commitRetry,
    );
    const user = newUser();
    mount(server, { ...EDITABLE, publisher: avatar.publisher });

    await sectionLoaded();
    await user.click(buttonNamed("Connect"));
    await screen.findByText("Connected");
    await waitFor(() => {
      expect(avatar.commits).toHaveLength(1);
    });
    await waitOutEveryRetry();
    expect(avatar.commits).toHaveLength(5);
    await advance(120_000);
    expect(avatar.commits).toHaveLength(5);
    await user.click(buttonNamed("Mascot saved: blue"));

    await waitFor(() => {
      expect(avatar.commits).toHaveLength(6);
    });
    expect(avatar.stages).toHaveLength(1);
    expect(avatar.commits[5]).toEqual({ bot: BOT, staged: stagedPicture(1) });
  });
});

describe("a mascot saved while the bot is connected", () => {
  it("replaces the picture still on its way, and the old one's answer commits nothing", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({ channels: [DISABLED_SLACK] });
    const avatar = createPublisher();
    const old: StagedBotPicture = {
      pictureId: "old-picture",
      expectedUpdatedAt: "old-revision",
    };
    avatar.stageScript.push(stageHeld(gate.promise, old));
    const user = newUser();
    mount(server, { ...EDITABLE, publisher: avatar.publisher });

    await sectionLoaded();
    await user.click(buttonNamed("Connect"));
    await screen.findByText("Connected");
    await waitFor(() => {
      expect(avatar.stages).toHaveLength(1);
    });
    await user.click(buttonNamed("Mascot saved: amber"));
    await waitFor(() => {
      expect(avatar.commits).toHaveLength(1);
    });
    gate.resolve();
    await advance(0);

    expect(avatar.commits).toEqual([{ bot: BOT, staged: stagedPicture(2) }]);
    expect(avatar.stages[0].png).toEqual(mascotPng(BLUE_LOOK));
    expect(avatar.stages[1].png).toEqual(mascotPng(AMBER_LOOK));
  });

  it("sends the saved look while Slack is connected", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const avatar = createPublisher();
    const user = newUser();
    mount(server, { ...EDITABLE, publisher: avatar.publisher });

    await sectionLoaded();
    await user.click(buttonNamed("Mascot saved: amber"));

    await waitFor(() => {
      expect(avatar.commits).toHaveLength(1);
    });
    expect(avatar.stages).toEqual([{ bot: BOT, png: mascotPng(AMBER_LOOK) }]);
  });

  it("sends nothing while Slack is not connected", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const avatar = createPublisher();
    const user = newUser();
    mount(server, { ...EDITABLE, publisher: avatar.publisher });

    await sectionLoaded();
    await user.click(buttonNamed("Mascot saved: amber"));
    await advance(5_000);

    expect(avatar.stages).toEqual([]);
    expect(avatar.commits).toEqual([]);
  });
});

describe("a picture kept across a reload", () => {
  it("is kept before the settings write, with the staged picture and its revision", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const avatar = createPublisher();
    let keptAtCommit: readonly KeptBotPicture[] = [];
    avatar.commitScript.push(() => {
      keptAtCommit = kept();
      return Promise.resolve({ kind: "done", value: null });
    });

    await connectOnFirstRun(server, avatar.publisher);
    await waitFor(() => {
      expect(avatar.commits).toHaveLength(1);
    });

    expect(keptAtCommit).toHaveLength(1);
    expect(keptAtCommit[0]).toMatchObject({
      bot: BOT,
      staged: stagedPicture(1),
    });
  });

  it("is settled from the server's read after a reload that lost the commit's answer: the settings name it, so nothing is sent", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const first = createPublisher();
    first.commitScript.push(commitHeld(never()));
    await connectOnFirstRun(server, first.publisher);
    await waitFor(() => {
      expect(first.commits).toHaveLength(1);
    });
    const gate = Promise.withResolvers<void>();
    const second = createPublisher();
    second.readScript.push(
      readHeld(gate.promise, {
        pictureId: stagedPicture(1).pictureId,
        updatedAt: "revision-after-commit",
      }),
    );

    reload(server, second.publisher);
    await sectionLoaded();
    await waitFor(() => {
      expect(audienceReads(server)).toBe(3);
    });
    await advance(0);
    gate.resolve();

    await waitFor(() => {
      expect(audienceReads(server)).toBe(4);
    });
    expect(second.reads).toEqual([BOT]);
    expect(second.stages).toEqual([]);
    expect(second.commits).toEqual([]);
    expect(kept()).toEqual([]);
  });

  it("commits the same staged picture again when the settings are still at the revision it was staged against", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const first = createPublisher();
    first.commitScript.push(commitHeld(never()));
    await connectOnFirstRun(server, first.publisher);
    await waitFor(() => {
      expect(first.commits).toHaveLength(1);
    });
    const second = createPublisher();
    second.readScript.push(
      readAnswer({
        pictureId: null,
        updatedAt: stagedPicture(1).expectedUpdatedAt,
      }),
    );

    reload(server, second.publisher);

    await waitFor(() => {
      expect(second.commits).toHaveLength(1);
    });
    expect(second.commits).toEqual([{ bot: BOT, staged: stagedPicture(1) }]);
    expect(second.stages).toEqual([]);
    await waitFor(() => {
      expect(kept()).toEqual([]);
    });
  });

  it("drops the picture, sending nothing, when the settings moved while the app was away", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const first = createPublisher();
    first.commitScript.push(commitHeld(never()));
    await connectOnFirstRun(server, first.publisher);
    await waitFor(() => {
      expect(first.commits).toHaveLength(1);
    });
    const second = createPublisher();
    second.readScript.push(
      readAnswer({ pictureId: "picture-elsewhere", updatedAt: "revision-9" }),
    );

    reload(server, second.publisher);
    await waitFor(() => {
      expect(second.reads).toHaveLength(1);
    });
    await advance(120_000);

    expect(second.stages).toEqual([]);
    expect(second.commits).toEqual([]);
    expect(kept()).toEqual([]);
  });

  it("stages a picture whose stage never answered, against the revision it was saved at, then commits what that stage answered", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const first = createPublisher();
    first.stageScript.push(stageHeld(never(), stagedPicture(1)));
    await connectOnFirstRun(server, first.publisher);
    await waitFor(() => {
      expect(first.stages).toHaveLength(1);
    });
    expect(kept()).toHaveLength(1);
    expect(kept()[0]).toMatchObject({
      bot: BOT,
      staged: null,
      revision: STAMP,
    });
    const second = createPublisher();
    second.readScript.push(readAnswer({ pictureId: null, updatedAt: STAMP }));

    reload(server, second.publisher);

    await waitFor(() => {
      expect(second.commits).toHaveLength(1);
    });
    expect(second.stages).toEqual([{ bot: BOT, png: mascotPng(BLUE_LOOK) }]);
    expect(second.commits).toEqual([{ bot: BOT, staged: stagedPicture(1) }]);
  });

  it("is never resumed under another account, and stays kept for its own", async () => {
    keepBotPicture("user-1", {
      bot: BOT,
      look: BLUE_LOOK,
      revision: "revision-1",
      staged: stagedPicture(1),
    });
    const before = kept();
    signIn("user-2");
    const avatar = createPublisher();

    mount(createServer({ channels: [DISABLED_SLACK] }), {
      ...EDITABLE,
      publisher: avatar.publisher,
    });
    await sectionLoaded();
    await advance(120_000);

    expect(before).toHaveLength(1);
    expect(avatar.reads).toEqual([]);
    expect(avatar.stages).toEqual([]);
    expect(avatar.commits).toEqual([]);
    expect(kept()).toEqual(before);
  });

  it("is forgotten when the person signs out, and the commit still on its way sends nothing further", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({ channels: [DISABLED_SLACK] });
    const avatar = createPublisher();
    avatar.commitScript.push(commitHeld(gate.promise));
    await connectOnFirstRun(server, avatar.publisher);
    await waitFor(() => {
      expect(avatar.commits).toHaveLength(1);
    });
    expect(window.localStorage.getItem(botAvatarPendingKey("user-1"))).not.toBe(
      null,
    );

    signOut();
    expect(window.localStorage.getItem(botAvatarPendingKey("user-1"))).toBe(
      null,
    );
    gate.resolve();
    await advance(120_000);

    expect(avatar.stages).toHaveLength(1);
    expect(avatar.commits).toHaveLength(1);
    expect(avatar.reads).toEqual([]);
    expect(window.localStorage.getItem(botAvatarPendingKey("user-1"))).toBe(
      null,
    );
  });

  it("is settled by a read when the commit's answer is lost in the same run: the settings name it, so it is committed once", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const avatar = createPublisher();
    avatar.commitScript.push(commitLost);
    avatar.readScript.push(
      readAnswer({
        pictureId: stagedPicture(1).pictureId,
        updatedAt: "revision-after-commit",
      }),
    );

    await connectOnFirstRun(server, avatar.publisher);
    await waitFor(() => {
      expect(avatar.commits).toHaveLength(1);
    });
    await advance(1_100);

    await waitFor(() => {
      expect(audienceReads(server)).toBe(3);
    });
    expect(avatar.reads).toEqual([BOT]);
    expect(avatar.stages).toHaveLength(1);
    expect(avatar.commits).toHaveLength(1);
    expect(kept()).toEqual([]);
  });
});
