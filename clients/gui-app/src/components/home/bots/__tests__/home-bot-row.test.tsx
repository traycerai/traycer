/**
 * A Home bot row (Tracy Bots): says working, idle or paused and never which
 * machine the bot runs on, and opens the Tracy surface on its channel through
 * the host this window reads (the effective host), moving an open surface off
 * a host this client can no longer dial.
 */
import { StrictMode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BotActivity,
  BotRecord,
  BotSessionActivity,
  BotTaskEntry,
} from "@traycer/protocol/host/bot/schemas";
import type { BotSubscriptionSnapshot } from "@/hooks/bots/use-bot-subscription";

interface MockState {
  effectiveHostId: string | null;
  snapshot: BotSubscriptionSnapshot | null;
}

const mocks = vi.hoisted(() => {
  const state: MockState = {
    effectiveHostId: "host-effective",
    snapshot: null,
  };
  return { state, navigate: vi.fn(), activateTabIntent: vi.fn() };
});

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => mocks.state.effectiveHostId,
  useDerivedEffectiveHostId: () => mocks.state.effectiveHostId,
}));
vi.mock("@/hooks/bots/use-bot-subscription", () => ({
  useBotSubscriptionForHost: () => ({
    snapshot: mocks.state.snapshot,
    deleted: false,
    error: null,
    isPending: false,
    resubscribe: vi.fn(),
  }),
}));
vi.mock("@/lib/tab-navigation", () => ({
  activateTabIntent: (_navigate: unknown, intent: unknown) => {
    mocks.activateTabIntent(intent);
    return true;
  },
}));

import {
  HomeBotRow,
  HomeSetupBotRow,
  type HomeBotHostReach,
} from "@/components/home/bots/home-bot-row";
import {
  drawsRobotGlyph,
  mascotPathsAt,
  renderedMascotPaths,
} from "@/components/bots/__tests__/mascot-drawing";
import {
  EMPTY_DIRECTORY_STATE,
  ONE_TEAM_MAIN_BOT_DIRECTORY,
  TEAM_MAIN_BOT_ID,
} from "@/lib/home-bots/__tests__/standalone-bots-fixtures";
import { useStandaloneBotsStore } from "@/stores/bots/standalone-bots-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useTracySurfaceStore } from "@/stores/bots/tracy-surface-store";

const BOT_ID = "bot_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const OWN = "host-own";
const EFFECTIVE = "host-effective";
const TEAMMATE = "host-teammate";
const SANDBOX = "host-sandbox";

const IDLE: BotSessionActivity = {
  state: "idle",
  startedAt: null,
  step: null,
  requestId: null,
  reason: null,
};
const REPLYING: BotSessionActivity = {
  state: "replying",
  startedAt: 5_000,
  step: "bun test",
  requestId: null,
  reason: null,
};

/** The bot's subscription snapshot carrying `activity`, the row's one source of working. */
function snapshotWith(activity: BotActivity | null): BotSubscriptionSnapshot {
  return {
    bot: BOT,
    tasks: [],
    openRequestCount: 0,
    conversationsRevision: null,
    notificationSubscriptions: null,
    surfaceActions: null,
    stoppedNotificationWatches: null,
    boundHost: { hostId: OWN, epoch: 1, isThisHost: false },
    activity,
  };
}

const BOT: BotRecord = {
  botId: BOT_ID,
  environmentId: "env-team",
  createdByUserId: "user-1",
  title: "Release Bot",
  harness: "claude",
  model: "opus",
  effort: null,
  profile: null,
  trunkChatId: "trunk-1",
  boundHostId: OWN,
  hostEpoch: 1,
  createdAt: 1_000,
  archivedAt: null,
  directive: null,
  replyMode: "thread",
  appConversationChatId: null,
};

interface Mount {
  readonly bot: BotRecord;
  /** The reader's own hosts. */
  readonly directory: ReadonlyArray<string>;
  /** Of those, the ones this client can dial. */
  readonly connectable: ReadonlyArray<string>;
  /** Whether the directory has answered; false makes `connectable` unknown. */
  readonly connectableResolved: boolean;
  readonly environmentHostIds: ReadonlySet<string> | null;
  /** The bot's environment's owner kind. */
  readonly environmentOwnerKind: "user" | "organization" | null;
  /** The reader's own hosts the registry calls personal; `null` while the
   * registry has not answered. */
  readonly personal: ReadonlyArray<string> | null;
  /** The row's "Created by …" line; null for none. */
  readonly createdBy: string | null;
  /** Whether the bot is its environment's main bot. */
  readonly isMain: boolean;
}

function reach(input: Mount): HomeBotHostReach {
  return {
    directoryHostIds: new Set(input.directory),
    connectableHostIds: new Set(input.connectable),
    connectableResolved: input.connectableResolved,
    personalHostIds: input.personal === null ? null : new Set(input.personal),
  };
}

const OWN_AND_DIALABLE: Mount = {
  bot: BOT,
  directory: [OWN, EFFECTIVE],
  connectable: [OWN, EFFECTIVE],
  connectableResolved: true,
  environmentHostIds: new Set(),
  environmentOwnerKind: "organization",
  personal: [],
  createdBy: null,
  isMain: false,
};

function mountRow(input: Mount): void {
  render(
    <StrictMode>
      <HomeBotRow
        bot={input.bot}
        hostReach={reach(input)}
        environmentHostIds={input.environmentHostIds}
        environmentOwnerKind={input.environmentOwnerKind}
        createdBy={input.createdBy}
        isMain={input.isMain}
      />
    </StrictMode>,
  );
}

/** The bot's trunk is idle, the reading every state case below starts from. */
function idleTrunk(): void {
  mocks.state.snapshot = snapshotWith({ trunk: IDLE, threads: {} });
}

function stateBadge(): { text: string; state: string | null } {
  const badge = screen.getByTestId("home-bot-state");
  return { text: badge.textContent, state: badge.getAttribute("data-state") };
}

/** The surface left open on `hostId`, as an earlier opener would have. */
function openSurfaceOn(hostId: string): void {
  useTracySurfaceStore.setState({
    open: true,
    hostId,
    botId: null,
    visitedBotIds: [],
  });
}

/** The window's host, as the row's hook and the opener each read it. */
function setEffectiveHost(hostId: string | null): void {
  mocks.state.effectiveHostId = hostId;
  useSelectionAuthorityStore.setState({
    effectiveHostId: hostId,
    servingPeer: hostId === null ? null : { kind: "computer", hostId },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  setEffectiveHost(EFFECTIVE);
  mocks.state.snapshot = null;
  useTracySurfaceStore.setState({
    open: false,
    hostId: null,
    botId: null,
    visitedBotIds: [],
  });
});

afterEach(() => {
  cleanup();
  useStandaloneBotsStore.setState(EMPTY_DIRECTORY_STATE);
});

describe("<HomeBotRow /> state", () => {
  it("says Idle for a bot on one of the reader's own hosts that can be dialled", () => {
    idleTrunk();
    mountRow(OWN_AND_DIALABLE);

    expect(stateBadge()).toEqual({ text: "Idle", state: "idle" });
  });

  it("says Working while the bot's trunk is replying", () => {
    mocks.state.snapshot = snapshotWith({ trunk: REPLYING, threads: {} });
    mountRow(OWN_AND_DIALABLE);

    expect(stateBadge()).toEqual({ text: "Working", state: "working" });
  });

  it("says Working while a thread is replying and the trunk is idle", () => {
    mocks.state.snapshot = snapshotWith({
      trunk: IDLE,
      threads: { "thread-1": REPLYING },
    });
    mountRow(OWN_AND_DIALABLE);

    expect(stateBadge()).toEqual({ text: "Working", state: "working" });
  });

  it("says Working while a thread is replying and no trunk is open", () => {
    mocks.state.snapshot = snapshotWith({
      trunk: null,
      threads: { "thread-1": REPLYING },
    });
    mountRow(OWN_AND_DIALABLE);

    expect(stateBadge().state).toBe("working");
  });

  it("says nothing before a snapshot arrives, or when it has no reading of the bot's activity", () => {
    mountRow(OWN_AND_DIALABLE);
    expect(screen.queryByTestId("home-bot-state")).toBeNull();
    cleanup();

    mocks.state.snapshot = snapshotWith(null);
    mountRow(OWN_AND_DIALABLE);
    expect(screen.queryByTestId("home-bot-state")).toBeNull();
    cleanup();

    mocks.state.snapshot = snapshotWith({ trunk: null, threads: {} });
    mountRow(OWN_AND_DIALABLE);
    expect(screen.queryByTestId("home-bot-state")).toBeNull();
  });

  it("says Paused for a bot on one of the reader's own hosts that cannot be dialled", () => {
    mountRow({ ...OWN_AND_DIALABLE, connectable: [EFFECTIVE] });

    expect(stateBadge()).toEqual({ text: "Paused", state: "paused" });
  });

  it("says Idle, not Paused, for a bot on the reader's own host while the host directory has not answered", () => {
    idleTrunk();
    mountRow({
      ...OWN_AND_DIALABLE,
      directory: [],
      connectable: [],
      connectableResolved: false,
    });

    expect(stateBadge()).toEqual({ text: "Idle", state: "idle" });
  });

  it("says Paused for a bot no host runs", () => {
    mountRow({ ...OWN_AND_DIALABLE, bot: { ...BOT, boundHostId: null } });

    expect(stateBadge()).toEqual({ text: "Paused", state: "paused" });
  });

  it("says Paused for a team bot bound to one of the reader's personal hosts, though it can be dialled", () => {
    mountRow({ ...OWN_AND_DIALABLE, personal: [OWN] });

    expect(stateBadge()).toEqual({ text: "Paused", state: "paused" });
  });

  it("says Working for a replying team bot while the registry has not answered which hosts are personal", () => {
    mocks.state.snapshot = snapshotWith({ trunk: REPLYING, threads: {} });
    mountRow({ ...OWN_AND_DIALABLE, personal: null });

    expect(stateBadge()).toEqual({ text: "Working", state: "working" });
  });

  it("says Idle for a personal environment's bot on the same dialable personal host", () => {
    idleTrunk();
    mountRow({
      ...OWN_AND_DIALABLE,
      environmentOwnerKind: "user",
      personal: [OWN],
    });

    expect(stateBadge()).toEqual({ text: "Idle", state: "idle" });
  });

  it("says Paused for a personal bot bound to a machine outside the reader's directory", () => {
    mountRow({
      ...OWN_AND_DIALABLE,
      bot: { ...BOT, boundHostId: TEAMMATE },
      environmentHostIds: new Set(),
    });

    expect(stateBadge().state).toBe("paused");
  });

  it("says Idle for a team bot on the team's sandbox, which the team's list carries", () => {
    idleTrunk();
    mountRow({
      ...OWN_AND_DIALABLE,
      bot: { ...BOT, boundHostId: SANDBOX },
      environmentHostIds: new Set([SANDBOX]),
    });

    expect(stateBadge().state).toBe("idle");
  });

  it("says Idle for a team bot while the team's machine list has not answered", () => {
    idleTrunk();
    mountRow({
      ...OWN_AND_DIALABLE,
      bot: { ...BOT, boundHostId: TEAMMATE },
      environmentHostIds: null,
    });

    expect(stateBadge().state).toBe("idle");
  });

  it("says Paused for a team bot on another member's laptop the team's list does not carry", () => {
    mountRow({
      ...OWN_AND_DIALABLE,
      bot: { ...BOT, boundHostId: TEAMMATE },
      environmentHostIds: new Set([SANDBOX]),
    });

    expect(stateBadge().state).toBe("paused");
  });

  it("follows the snapshot's fresher bound host", () => {
    mocks.state.snapshot = {
      bot: { ...BOT, boundHostId: null, hostEpoch: 2 },
      tasks: [],
      openRequestCount: 0,
      conversationsRevision: null,
      notificationSubscriptions: null,
      surfaceActions: null,
      stoppedNotificationWatches: null,
      boundHost: { hostId: null, epoch: 2, isThisHost: false },
      activity: null,
    };
    mountRow(OWN_AND_DIALABLE);

    expect(stateBadge().state).toBe("paused");
  });

  it("names no machine, offline state or working dot, whatever the state", () => {
    idleTrunk();
    for (const input of [
      OWN_AND_DIALABLE,
      { ...OWN_AND_DIALABLE, connectable: [EFFECTIVE] },
      { ...OWN_AND_DIALABLE, bot: { ...BOT, boundHostId: null } },
    ]) {
      mountRow(input);
      const row = screen.getByTestId("home-bot-row");
      expect(row.textContent).toContain("Release Bot");
      expect(row.textContent).not.toMatch(
        /host-|Studio Mac|Laptop|offline|No host/i,
      );
      expect(screen.queryByTestId("home-bot-host")).toBeNull();
      expect(screen.queryByTestId("home-bot-working")).toBeNull();
      cleanup();
    }
  });
});

describe("<HomeBotRow /> open", () => {
  it("opens the surface on the bot's channel through the effective host, never the bound host", async () => {
    const user = userEvent.setup();
    mountRow(OWN_AND_DIALABLE);

    await user.click(screen.getByTestId("home-bot-row"));

    expect(useTracySurfaceStore.getState()).toMatchObject({
      open: true,
      hostId: EFFECTIVE,
    });
    expect(mocks.activateTabIntent).toHaveBeenCalledTimes(1);
    expect(mocks.activateTabIntent).toHaveBeenCalledWith({
      kind: "tracy",
      botId: BOT_ID,
    });
  });

  it("opens through the effective host for a paused bot too", async () => {
    const user = userEvent.setup();
    mountRow({ ...OWN_AND_DIALABLE, bot: { ...BOT, boundHostId: null } });

    await user.click(screen.getByTestId("home-bot-row"));

    expect(useTracySurfaceStore.getState().hostId).toBe(EFFECTIVE);
    expect(mocks.activateTabIntent).toHaveBeenCalledTimes(1);
  });

  it("keeps an open surface on a host this client can still dial", async () => {
    const user = userEvent.setup();
    openSurfaceOn(OWN);
    mountRow(OWN_AND_DIALABLE);

    await user.click(screen.getByTestId("home-bot-row"));

    expect(useTracySurfaceStore.getState().hostId).toBe(OWN);
    expect(mocks.activateTabIntent).toHaveBeenCalledTimes(1);
  });

  it("moves an open surface off a host this client can no longer dial onto the effective host", async () => {
    const user = userEvent.setup();
    openSurfaceOn(TEAMMATE);
    mountRow(OWN_AND_DIALABLE);

    await user.click(screen.getByTestId("home-bot-row"));

    expect(useTracySurfaceStore.getState().hostId).toBe(EFFECTIVE);
    expect(mocks.activateTabIntent).toHaveBeenCalledTimes(1);
  });

  it("keeps an open surface where it is while the directory has not answered, whatever host it is on", async () => {
    const user = userEvent.setup();
    openSurfaceOn(TEAMMATE);
    mountRow({
      ...OWN_AND_DIALABLE,
      connectable: [],
      connectableResolved: false,
    });

    await user.click(screen.getByTestId("home-bot-row"));

    expect(useTracySurfaceStore.getState().hostId).toBe(TEAMMATE);
    expect(mocks.activateTabIntent).toHaveBeenCalledTimes(1);
  });

  it("opens nothing, and disables the row, while there is no effective host", async () => {
    const user = userEvent.setup();
    setEffectiveHost(null);
    mountRow(OWN_AND_DIALABLE);

    const row = screen.getByTestId("home-bot-row");
    expect(row).toHaveProperty("disabled", true);
    await user.click(row);

    expect(useTracySurfaceStore.getState().hostId).toBeNull();
    expect(mocks.activateTabIntent).not.toHaveBeenCalled();
  });
});

describe("<HomeBotRow /> main bot", () => {
  it("marks the environment's main bot with a star beside its title, labelled Main bot on hover", async () => {
    const user = userEvent.setup();
    mountRow({ ...OWN_AND_DIALABLE, isMain: true });

    const star = screen.getByRole("img", { name: "Main bot" });
    expect(star).toBe(screen.getByTestId("home-bot-main"));
    expect(screen.getByTestId("home-bot-row").textContent).not.toContain(
      "Main",
    );

    await user.hover(star);
    expect((await screen.findByRole("tooltip")).textContent).toBe("Main bot");
    // The tooltip is the star's name, not also its description.
    expect(star.getAttribute("aria-describedby")).toBeNull();
  });

  it("shows no star for any other bot", () => {
    mountRow(OWN_AND_DIALABLE);

    expect(screen.queryByRole("img", { name: "Main bot" })).toBeNull();
  });
});

describe("<HomeBotRow /> tasks", () => {
  const TASK: BotTaskEntry = {
    taskId: "task-1",
    cadence: { kind: "every", seconds: 21_600 },
    lastCheckinAt: null,
    lastCheckin: null,
    nextAt: null,
    state: "tracking",
    endedReason: null,
    createdByUserId: null,
    spun: true,
    label: null,
    originRequestId: null,
    createdByChatId: null,
    inputNeeded: null,
    pause: null,
    stop: null,
    runRequest: null,
  };

  it("counts the tasks the bot spun and says nothing of check-ins", () => {
    mocks.state.snapshot = {
      ...snapshotWith({ trunk: IDLE, threads: {} }),
      tasks: [
        TASK,
        { ...TASK, taskId: "task-2" },
        { ...TASK, taskId: "task-3", spun: false },
      ],
    };
    mountRow(OWN_AND_DIALABLE);

    expect(screen.getByTestId("home-bot-tasks").textContent).toBe("2 tasks");
    expect(screen.getByTestId("home-bot-row").textContent).not.toContain(
      "check-in",
    );
  });
});

describe("<HomeBotRow /> picture", () => {
  it("draws the bot's own mascot at 24px, not the robot glyph an agent wears", () => {
    mountRow(OWN_AND_DIALABLE);

    const row = screen.getByTestId("home-bot-row");
    expect(renderedMascotPaths(row)).toEqual(mascotPathsAt(BOT_ID, false, 24));
    expect(drawsRobotGlyph(row)).toBe(false);
  });

  it("draws the environment's main bot as its plain mascot", () => {
    useStandaloneBotsStore.setState({
      directory: ONE_TEAM_MAIN_BOT_DIRECTORY,
      settled: true,
    });
    mountRow({
      ...OWN_AND_DIALABLE,
      bot: { ...BOT, botId: TEAM_MAIN_BOT_ID },
      isMain: true,
    });

    expect(renderedMascotPaths(screen.getByTestId("home-bot-row"))).toEqual(
      mascotPathsAt(TEAM_MAIN_BOT_ID, true, 24),
    );
  });
});

describe("<HomeSetupBotRow /> picture", () => {
  it("draws the team's main bot as its mascot at 24px, not the robot glyph", () => {
    useStandaloneBotsStore.setState({
      directory: ONE_TEAM_MAIN_BOT_DIRECTORY,
      settled: true,
    });
    render(
      <HomeSetupBotRow
        setup={{
          environmentId: "env-team",
          teamName: "traycerai",
          botId: TEAM_MAIN_BOT_ID,
          title: "Tracy",
        }}
        hostReach={reach(OWN_AND_DIALABLE)}
      />,
    );

    const row = screen.getByTestId("home-bot-setup-row");
    expect(renderedMascotPaths(row)).toEqual(
      mascotPathsAt(TEAM_MAIN_BOT_ID, true, 24),
    );
    expect(drawsRobotGlyph(row)).toBe(false);
  });
});
