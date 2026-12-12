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
  buttonNamed,
  createPublisher,
  createServer,
  mount,
  opsOf,
  sectionLoaded,
  signIn,
  signOut,
  stagedPicture,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import type {
  BotAvatarStep,
  StagedBotPicture,
} from "@/hooks/bot-connectors/bot-avatar-sync";
import { mascotPng } from "@/lib/task-bots/mascot-png";

type StageStep = BotAvatarStep<StagedBotPicture>;
type CommitStep = BotAvatarStep<null>;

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
