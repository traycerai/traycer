import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConnectorPress,
  ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { useDiscordPage } from "@/hooks/bot-connectors/use-discord-page";
import type { ConnectorServicesResult } from "@/hooks/environment/use-connector-services";

const discord = vi.hoisted<{
  readonly presses: ConnectorPress[];
  view: ReturnView | null;
  cancel: () => Promise<boolean>;
}>(() => ({
  presses: [],
  view: null,
  cancel: () => Promise.resolve(true),
}));

// A press stays on its way: each test says how its trip goes.
vi.mock("@/components/settings/environment/unified-connector-connect", () => ({
  connectFromSettings: (press: ConnectorPress) => {
    discord.presses.push(press);
    return new Promise<void>(() => undefined);
  },
}));
vi.mock("@/hooks/environment/use-connector-services", () => ({
  useRenderedConnectorServicesRead: () => ({
    viewerId: "user-1",
    cloud: { onOriginSignIn: () => true },
    auth: { currentAuthEra: () => ({ identity: "user-1" }) },
    accessCurrent: () => true,
  }),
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
    returnView: () => discord.view,
    returnActions: () => ({ cancelAndWait: () => discord.cancel() }),
  }),
);

const OPEN_TRIP: ReturnView = {
  github: false,
  askers: [],
  discord: null,
  teamsApproval: null,
  discordInstall: null,
  key: "discord",
  name: "Discord",
  catalogueId: "discord",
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
  bots: [],
};

const SERVICES: ConnectorServicesResult = {
  viewKey: "view-1",
  answer: null,
  data: {
    connectors: [
      {
        catalogueId: "discord",
        tools: null,
        events: { status: "disconnected", installs: [] },
        actionSnapshot: { tools: null, install: null },
      },
    ],
  },
  readAt: 1,
  error: null,
  isPending: false,
  isError: false,
  isSuccess: true,
  isFetching: false,
  isAwaited: false,
  isFetchedAfterMount: true,
  accessRefused: false,
  isViewAllowed: () => true,
  fetchStatus: "idle",
  refetch: () => Promise.resolve(),
  reread: () => Promise.resolve(false),
};

beforeEach(() => {
  discord.presses.length = 0;
  discord.view = null;
  discord.cancel = () => Promise.resolve(true);
});

afterEach(cleanup);

function shown() {
  return renderHook(
    (environmentId: string) => useDiscordPage(environmentId, SERVICES),
    { initialProps: "env-a" },
  );
}

describe("a press for Discord's page", () => {
  it("says it connected when Try again goes through after a refusal", async () => {
    const page = shown();
    const onEnd = vi.fn();
    act(() => {
      void page.result.current.open({ server: null, trip: null, onEnd });
    });
    await waitFor(() => expect(discord.presses).toHaveLength(1));
    const press = discord.presses.at(-1);
    if (press === undefined) throw new Error("no press");

    act(() => press.refused("connector_provider_refused", null, OPEN_TRIP));
    // Try again keeps the callbacks of the press that was refused.
    act(() => press.ended?.("connected", false));

    expect(onEnd.mock.calls).toEqual([["attempt_failed"], ["connected"]]);
  });

  it("opens nothing once the environment changed while the last trip ended", async () => {
    const cancelled = Promise.withResolvers<boolean>();
    discord.view = OPEN_TRIP;
    discord.cancel = () => cancelled.promise;
    const page = shown();
    const onEnd = vi.fn();
    act(() => {
      void page.result.current.open({ server: null, trip: null, onEnd });
    });

    page.rerender("env-b");
    await act(async () => {
      cancelled.resolve(true);
      await cancelled.promise;
    });

    expect(discord.presses).toEqual([]);
    expect(onEnd.mock.calls).toEqual([["failed"]]);
  });
});
