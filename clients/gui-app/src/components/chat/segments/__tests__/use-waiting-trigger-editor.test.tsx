import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { DeferredTriggerProposal } from "../deferred-trigger-proposal";
import { TriggerProposalProvider } from "../trigger-proposal-provider";
import { useWaitingTriggerEditor } from "../use-waiting-trigger-editor";
import {
  ACCEPTED,
  attend,
  blur,
  CHAT_ID,
  connect,
  disposeOpened,
  emitStatus,
  EPIC_ID,
  FULL_LINE,
  HOST_ID,
  openWaitingSession,
  RESOLVE_FRAME,
  resolveFrames,
  settle,
  SURFACE,
  WAITING_STAMP,
  waitingTriggersOf,
  type WaitingSession,
} from "@/stores/chats/__tests__/waiting-trigger-test-support";

const world = vi.hoisted(() => ({
  viewerId: "user-1",
  failed: false,
  environments: undefined as
    | undefined
    | ReadonlyArray<{
        ownerKind: string;
        environmentId: string;
        effectiveRole: string | null;
      }>,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => world.viewerId,
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    isError: world.failed,
    data:
      world.environments === undefined
        ? undefined
        : { environments: world.environments },
  }),
}));

const ME = "user-1";
const TEAM = "env-1";
const team = (effectiveRole: string | null) => [
  { ownerKind: "organization", environmentId: TEAM, effectiveRole },
];
const flush = () =>
  act(async () => {
    await settle();
  });

function Tile(props: {
  readonly session: WaitingSession;
  readonly bot: ConnectorBotKey;
  readonly canEdit: boolean;
}) {
  const eligible = useWaitingTriggerEditor(props.bot, props.canEdit);
  return (
    <TriggerProposalProvider
      bot={props.bot}
      hostId={HOST_ID}
      canEdit={props.canEdit}
      canWrite={props.canEdit}
      canDismissConnect={props.canEdit}
      surfaceId={SURFACE}
      waitingTriggers={eligible ? waitingTriggersOf(props.session) : undefined}
    >
      <DeferredTriggerProposal blockId="block-1" proposal={WAITING_STAMP} />
    </TriggerProposalProvider>
  );
}

async function open(owner: string, canEdit: boolean) {
  const session = openWaitingSession(FULL_LINE);
  attend(session, SURFACE);
  connect(session, { ...ACCEPTED, chatUserId: owner, ownerUserId: owner });
  const client = new QueryClient();
  const tree = () => (
    <QueryClientProvider client={client}>
      <Tile
        session={session}
        bot={{ taskId: EPIC_ID, botOwnerKey: owner, botChatId: CHAT_ID }}
        canEdit={canEdit}
      />
    </QueryClientProvider>
  );
  const view = render(tree());
  await flush();
  return {
    session,
    update: async () => {
      view.rerender(tree());
      await flush();
    },
  };
}

beforeEach(() => {
  world.viewerId = ME;
  world.failed = false;
  world.environments = [];
});
afterEach(() => {
  cleanup();
  disposeOpened();
});

describe("waiting trigger editor access", () => {
  it.each([
    ["the person's own bot", ME, true, undefined],
    ["a team admin", TEAM, true, team("admin")],
    ["a team editor", TEAM, true, team("editor")],
    ["another person's personal bot", "user-2", false, []],
    ["a team viewer who is a task editor", TEAM, false, team("viewer")],
    ["an unknown team role", TEAM, false, team(null)],
    ["a missing environment", TEAM, false, []],
    ["a pending directory read", TEAM, false, undefined],
  ] as const)(
    "checks the seat for %s",
    async (_name, owner, eligible, environments) => {
      world.environments = environments;
      const { session } = await open(owner, true);
      expect(resolveFrames(session)).toEqual(eligible ? [RESOLVE_FRAME] : []);
      expect(screen.queryAllByRole("button", { name: "Not now" })).toHaveLength(
        eligible ? 1 : 0,
      );
      expect(
        screen.getByText("Waiting for someone who can approve."),
      ).not.toBeNull();
    },
  );

  it("keeps a team admin without task edit rights passive", async () => {
    world.environments = team("admin");
    const { session } = await open(TEAM, false);
    expect(resolveFrames(session)).toEqual([]);
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("withdraws an editor revoked during checking and starts a new pass on regain", async () => {
    world.environments = team("admin");
    const { session, update } = await open(TEAM, true);
    act(() => emitStatus(session, "block-1", "checking"));
    expect(screen.getByText("Checking…")).not.toBeNull();
    world.environments = team("viewer");
    await update();
    expect(screen.queryByText("Checking…")).toBeNull();
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(
      screen.getByText("Waiting for someone who can approve."),
    ).not.toBeNull();
    act(() => {
      blur(session, SURFACE);
      attend(session, SURFACE);
    });
    await flush();
    expect(resolveFrames(session)).toHaveLength(1);
    world.environments = team("editor");
    await update();
    expect(resolveFrames(session)).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Not now" })).not.toBeNull();
    expect(screen.queryByText("Checking…")).toBeNull();
  });

  it("withdraws team access on a failed reread even with cached editor data", async () => {
    world.environments = team("editor");
    const { update } = await open(TEAM, true);
    expect(screen.getByRole("button", { name: "Not now" })).not.toBeNull();
    world.failed = true;
    await update();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });
  it("withdraws personal access when the signed-in person changes", async () => {
    const { update } = await open(ME, true);
    expect(screen.getByRole("button", { name: "Not now" })).not.toBeNull();
    world.viewerId = "user-2";
    await update();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });
});
