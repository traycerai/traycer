import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PoolComposerActions } from "@/components/composer/pool-composer-actions";
import { NewBotTabHostNotice } from "@/components/epic-canvas/renderers/new-bot-tab-host-notice";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { NewBotTabHost } from "@/hooks/host/use-new-bot-tab-host";
import { hostNotConnectedLine } from "@/lib/composer/landing-placement";
import type { NewBotHostAnswer } from "@/lib/composer/new-bot-host";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { announceSurfaceHostPick } from "@/stores/host/surface-host-selection-store";
import {
  closeChatDraft,
  createChatDraft,
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";

const shown = vi.hoisted(() => ({
  actions: [] as Array<Parameters<typeof PoolComposerActions>[0]>,
  wakes: [] as string[],
}));

vi.mock("@/components/composer/pool-composer-actions", () => ({
  PoolComposerActions: (props: Parameters<typeof PoolComposerActions>[0]) => {
    shown.actions.push(props);
    return <div data-testid="pool-actions">Start a sandbox</div>;
  },
}));

vi.mock("@/lib/sandboxes/sandbox-wake", () => ({
  wakeSandboxOnPick: (host: { hostId: string }) => {
    shown.wakes.push(host.hostId);
  },
}));

vi.mock("@/components/composer/use-pending-sandbox-placement", () => ({
  useMessageSandboxOnItsWay: () => false,
}));

const NONE_ANSWER: NewBotHostAnswer = {
  hostId: null,
  tier: null,
  ownerRead: true,
  holdable: false,
  settled: false,
  none: true,
  onSandbox: false,
  thisComputerAllowed: true,
  foreignHostId: null,
  ownerUnreadHostId: null,
};

const USER = "user-1";

function newDraft(): Promise<ChatDraft> {
  return createChatDraft(
    {
      userId: USER,
      epicId: "epic-1",
      hostId: POOL_HOST_ID,
      thread: null,
      fork: null,
      anchorTitle: null,
      anchorText: null,
      startMessage: null,
    },
    null,
  );
}

function sandbox(hostId: string, state: "awake" | "stopped"): HostScopeOption {
  return hostScopeOptionFixture({
    hostId,
    name: `Box ${hostId}`,
    kind: "sandbox",
    isLocalMachine: false,
    connectable: state === "awake",
    sandbox: {
      state,
      registryState: state,
      frozen: false,
      teamOwned: false,
      ownerKind: "user",
      summary: sandboxSummaryFixture({ hostId, id: `${hostId}-id`, state }),
    },
  });
}

function rule(
  hosts: readonly HostScopeOption[],
  known: boolean,
): NewBotTabHost {
  return {
    answer: NONE_ANSWER,
    taskPin: null,
    hostsKnown: known,
    hosts,
  };
}

function notice(input: {
  readonly draft: ChatDraft;
  readonly rule: NewBotTabHost;
  readonly hostId: string;
  readonly follows: boolean;
  readonly onPick: (hostId: string) => void;
  readonly onSandboxReady: (hostId: string) => void;
}) {
  return render(
    <NewBotTabHostNotice
      draft={input.draft}
      rule={input.rule}
      hostId={input.hostId}
      follows={input.follows}
      unavailable
      onPick={input.onPick}
      onSandboxReady={input.onSandboxReady}
    />,
  );
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  shown.actions.length = 0;
  shown.wakes.length = 0;
});

afterEach(() => {
  cleanup();
  useChatDrafts.setState(new Map(), true);
});

describe("NewBotTabHostNotice", () => {
  it("offers the start buttons on this draft once no host can take the bot and every host is known", async () => {
    const current = await newDraft();
    notice({
      draft: current,
      rule: rule([], true),
      hostId: POOL_HOST_ID,
      follows: true,
      onPick: vi.fn(),
      onSandboxReady: vi.fn(),
    });

    expect(screen.getByTestId("pool-actions")).toBeTruthy();
    expect(shown.actions.at(-1)).toMatchObject({
      epicId: "epic-1",
      draftId: current.id,
    });
  });

  it("offers nothing while a host may still turn up", async () => {
    notice({
      draft: await newDraft(),
      rule: rule([], false),
      hostId: POOL_HOST_ID,
      follows: true,
      onPick: vi.fn(),
      onSandboxReady: vi.fn(),
    });

    expect(screen.queryByTestId("pool-actions")).toBeNull();
  });

  it("says that a picked computer is not connected, and offers no sandbox", async () => {
    const computer = hostScopeOptionFixture({
      hostId: "gone-computer",
      name: "Gone Mac",
      isLocalMachine: false,
      connectable: false,
    });
    notice({
      draft: await newDraft(),
      rule: rule([computer], true),
      hostId: "gone-computer",
      follows: false,
      onPick: vi.fn(),
      onSandboxReady: vi.fn(),
    });

    expect(screen.getByRole("status").textContent).toBe(
      hostNotConnectedLine("Gone Mac"),
    );
    expect(screen.queryByTestId("pool-actions")).toBeNull();
  });

  it("says nothing while the tab still follows the rule, since it moves by itself", async () => {
    const computer = hostScopeOptionFixture({
      hostId: "gone-computer",
      isLocalMachine: false,
      connectable: false,
    });
    notice({
      draft: await newDraft(),
      rule: rule([computer], true),
      hostId: "gone-computer",
      follows: true,
      onPick: vi.fn(),
      onSandboxReady: vi.fn(),
    });

    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers only Wake for a picked sandbox that fell asleep, and wakes it as picking its row does", async () => {
    const onPick = vi.fn();
    notice({
      draft: await newDraft(),
      rule: rule([sandbox("sbx-1", "stopped")], true),
      hostId: "sbx-1",
      follows: false,
      onPick,
      onSandboxReady: vi.fn(),
    });

    fireEvent.click(screen.getByRole("button", { name: "Wake Box sbx-1" }));

    expect(onPick).toHaveBeenCalledExactlyOnceWith("sbx-1");
    expect(shown.wakes).toEqual(["sbx-1"]);
    expect(screen.queryByTestId("pool-actions")).toBeNull();
  });

  describe("a sandbox started from this draft", () => {
    async function startedFromHere() {
      const current = await newDraft();
      notice({
        draft: current,
        rule: rule([], true),
        hostId: POOL_HOST_ID,
        follows: true,
        onPick: vi.fn(),
        onSandboxReady: vi.fn(),
      });
      const props = shown.actions.at(-1);
      if (props === undefined)
        throw new Error("the draft's start buttons were not drawn");
      const gone = vi.fn();
      const watch = props.watchPlacement;
      if (watch === null) throw new Error("the start buttons watch no draft");
      watch(gone);
      return { gone, id: current.id };
    }

    it("stays this draft's while nothing else happened to it", async () => {
      const { gone, id } = await startedFromHere();

      act(() => announceSurfaceHostPick("another-surface"));

      expect(gone).not.toHaveBeenCalled();
      expect(useChatDrafts.getState().has(id)).toBe(true);
    });

    it("is no longer this draft's after another host is picked for it", async () => {
      const { gone, id } = await startedFromHere();

      act(() => announceSurfaceHostPick(id));

      expect(gone).toHaveBeenCalledTimes(1);
    });

    it("is no longer this draft's once the draft is closed", async () => {
      const { gone, id } = await startedFromHere();

      await act(() => closeChatDraft(USER, id));

      expect(gone).toHaveBeenCalledTimes(1);
    });
  });
});
