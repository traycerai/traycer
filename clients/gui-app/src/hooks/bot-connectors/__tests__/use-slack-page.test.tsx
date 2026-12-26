import { act, renderHook, type RenderHookResult } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConnectorPress,
  ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import {
  useSlackPage,
  type SlackPage,
  type SlackPageTrip,
} from "@/hooks/bot-connectors/use-slack-page";

const slack = vi.hoisted<{
  readonly presses: ConnectorPress[];
  readonly listeners: Set<() => void>;
  view: ReturnView | null;
  environmentId: string;
}>(() => ({
  presses: [],
  listeners: new Set(),
  view: null,
  environmentId: "",
}));

// A press stays on its way: each test says how its trip goes.
vi.mock("@/components/settings/environment/unified-connector-connect", () => ({
  connectFromSettings: (press: ConnectorPress) => {
    slack.presses.push(press);
    return new Promise<void>(() => undefined);
  },
}));
vi.mock("@/hooks/environment/use-connector-services", () => ({
  useConnectorServices: () => ({
    data: { connectors: [{ catalogueId: "slack" }] },
    answer: null,
  }),
  useRenderedConnectorServicesRead: () => ({
    viewerId: "user-1",
    cloud: { onOriginSignIn: () => true },
    auth: { currentAuthEra: () => ({ identity: "user-1" }) },
    accessCurrent: () => true,
  }),
}));
vi.mock("@/hooks/environment/use-host-own-environment", () => ({
  useHostOwnEnvironment: () => ({ environmentId: slack.environmentId }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/components/settings/environment/use-connector-return", () => ({
  useConnectorReturn: () => null,
}));
vi.mock(
  "@/components/settings/environment/connector-return-broker",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/environment/connector-return-broker")
    >()),
    returnView: () => slack.view,
    subscribeReturns: (listener: () => void) => {
      slack.listeners.add(listener);
      return () => {
        slack.listeners.delete(listener);
      };
    },
  }),
);

const OPEN_TRIP: ReturnView = {
  github: false,
  discord: null,
  discordInstall: null,
  key: "slack",
  name: "Slack",
  catalogueId: "slack",
  phase: 1,
  state: { kind: "waiting", copied: false },
  busy: false,
  doing: null,
  failure: null,
  browserFailed: false,
  second: false,
  cancelling: false,
  exhausted: false,
  copyLimit: false,
  line: null,
  workspace: null,
  approvedPlace: null,
  asksForEvents: true,
  askers: [],
  bots: [],
  teamsApproval: null,
};
const FAILED_TRIP: ReturnView = { ...OPEN_TRIP, state: { kind: "failed" } };

let environments = 0;

beforeEach(() => {
  slack.presses.length = 0;
  slack.listeners.clear();
  slack.view = null;
  // The trips' bots outlive a test, so each test has its own environment.
  environments += 1;
  slack.environmentId = `environment-${environments}`;
});

function bot(botChatId: string) {
  return renderHook(() => useSlackPage("host-a", botChatId));
}

function open(
  page: RenderHookResult<SlackPage, unknown>,
  onEnd: SlackPageTrip["onEnd"],
): ConnectorPress {
  act(() => page.result.current.open({ onlyPerson: false, onEnd }));
  const press = slack.presses.at(-1);
  if (press === undefined) throw new Error("no press");
  return press;
}

describe("useSlackPage", () => {
  it("gives a trip to the bot that opened it, and to one that joins it", () => {
    const first = bot("chat-1");
    const second = bot("chat-2");

    open(first, () => undefined);

    expect(first.result.current.own).toBe(true);
    expect(second.result.current.own).toBe(false);

    slack.view = OPEN_TRIP;
    open(second, () => undefined);

    expect(first.result.current.own).toBe(true);
    expect(second.result.current.own).toBe(true);
  });

  it("gives a new trip to its opener alone", () => {
    const first = bot("chat-1");
    const second = bot("chat-2");
    const failed = open(first, () => undefined);
    // A failed attempt keeps its bot, to show why.
    act(() => failed.refused("connector_provider_refused", null, FAILED_TRIP));
    expect(first.result.current.own).toBe(true);

    slack.view = FAILED_TRIP;
    const next = open(second, () => undefined);

    expect(first.result.current.own).toBe(false);
    expect(second.result.current.own).toBe(true);

    act(() => next.ended?.("cancelled", false));

    expect(second.result.current.own).toBe(false);
  });

  it("still tells a closed row how its trip ended", () => {
    const page = bot("chat-1");
    const onEnd = vi.fn();
    const press = open(page, onEnd);

    page.unmount();

    expect(press.lifetime()).toBe(true);
    act(() => press.ended?.("cancelled", false));
    expect(onEnd).toHaveBeenCalledExactlyOnceWith("cancelled", false);
  });

  it("drops a press once the row shows another environment", () => {
    const page = bot("chat-1");
    const press = open(page, () => undefined);
    expect(press.lifetime()).toBe(true);

    slack.environmentId = "another-environment";
    page.rerender();

    expect(press.lifetime()).toBe(false);
  });

  it("tells a bot that joined an open trip when that trip fails", () => {
    const first = bot("chat-1");
    const second = bot("chat-2");
    const onEnd = vi.fn();
    open(first, () => undefined);
    slack.view = OPEN_TRIP;
    open(second, onEnd);
    expect(slack.listeners.size).toBe(1);

    slack.view = FAILED_TRIP;
    act(() => {
      for (const listener of [...slack.listeners]) listener();
    });

    expect(onEnd).toHaveBeenCalledExactlyOnceWith("attempt_failed", false);
    expect(second.result.current.own).toBe(true);
    expect(slack.listeners.size).toBe(0);
  });

  it("says it connected when Try again goes through after a refusal", () => {
    const page = bot("chat-1");
    const onEnd = vi.fn();
    const press = open(page, onEnd);

    act(() => press.refused("connector_provider_refused", null, FAILED_TRIP));
    // Try again keeps the callbacks of the press that was refused.
    act(() => press.ended?.("connected", false));

    expect(onEnd.mock.calls).toEqual([
      ["attempt_failed", false],
      ["connected", false],
    ]);
  });
});
