/**
 * A chat's tile while its task waits behind the screen. It is not drawn when
 * the task leaves, nor when it returns, and what changed meanwhile is right in
 * the draw that shows it again.
 */
import "./chat-tile-queue-edit-stubs";
import { act, screen } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  ProviderManagedInstallState,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { keptChatsHost } from "@/components/chat/composer/__tests__/kept-chats-host";
import {
  pinProfile,
  providerState,
  removedEntry,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import type { HostRpcRegistry } from "@/lib/host";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  assistantRecord,
  botSend,
  opening,
} from "./chat-tile-courier-reactions-fixtures";
import { setEvictedTilePaneVisible } from "./chat-tile-evicted-send-pane-visibility-state";
import { emitMessages } from "./chat-tile-old-history-harness";
import { tileHostClient } from "./chat-tile-queue-edit-captures";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

const draws = vi.hoisted(() => ({ tile: 0, body: 0, messages: 0 }));

// Counted inside each component, by a hook it alone calls once in every draw.
vi.mock("@/components/chat/chat-load-focus-hold", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/components/chat/chat-load-focus-hold")
    >();
  return {
    ...actual,
    useChatLoadFocusHold: (
      ...args: Parameters<typeof actual.useChatLoadFocusHold>
    ) => {
      draws.tile += 1;
      return actual.useChatLoadFocusHold(...args);
    },
  };
});
vi.mock(
  "@/components/epic-canvas/renderers/chat-tile-opening",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/epic-canvas/renderers/chat-tile-opening")
      >();
    return {
      ...actual,
      useRetiredSentDraft: (
        ...args: Parameters<typeof actual.useRetiredSentDraft>
      ) => {
        draws.body += 1;
        actual.useRetiredSentDraft(...args);
      },
    };
  },
);

vi.mock(
  "@/components/chat/use-tombstoned-profile-label",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/chat/use-tombstoned-profile-label")
      >();
    return {
      ...actual,
      useTombstonedProfileLabel: (
        ...args: Parameters<typeof actual.useTombstonedProfileLabel>
      ) => {
        draws.messages += 1;
        return actual.useTombstonedProfileLabel(...args);
      },
    };
  },
);

const NO_DRAWS = { tile: 0, body: 0, messages: 0 };
const FIRST_MESSAGE = "Can you check the notes?";

function resetDraws(): void {
  Object.assign(draws, NO_DRAWS);
}

type ProvidersList = ResponseOfMethod<HostRpcRegistry, "providers.list">;

const WORK: ProviderProfile = pinProfile({
  profileId: "work-row",
  label: "Work",
  kind: "managed",
  enabled: true,
  authStatus: "authenticated",
  aliases: [],
  personNotice: null,
  terminalOnThisComputer: false,
  otherNames: [],
});
const OTHER: ProviderProfile = {
  ...WORK,
  profileId: "other-row",
  label: "Other",
};

function accounts(
  profiles: ReadonlyArray<ProviderProfile>,
  removed: ReadonlyArray<string>,
): ProvidersList {
  return {
    providers: [
      providerState({
        providerId: "codex",
        authStatus: "authenticated",
        profiles,
      }),
    ],
    native: null,
    removedProfiles: removed.map((profileId) =>
      removedEntry({ providerId: "codex", profileId, aliases: [] }),
    ),
  };
}

/** The same accounts, while the computer installs the chat's agent. */
function installing(state: ProviderManagedInstallState): ProvidersList {
  const list = accounts([WORK, OTHER], []);
  return {
    ...list,
    providers: [
      ...list.providers,
      {
        ...providerState({
          providerId: "claude-code",
          authStatus: "authenticated",
          profiles: [],
        }),
        managedInstallState: state,
      },
    ],
  };
}

const NEXT_STEP = "/implementation-validation all";

/** The agent ends its turn with a step the person can send. */
function offersNextStep(): Message {
  return assistantRecord("next-steps", 200, [
    {
      type: "text",
      blockId: "next-steps-block",
      text: `<TRAYCER_NEXT_STEPS>\nDone.\n\n- [] ${NEXT_STEP}\n</TRAYCER_NEXT_STEPS>`,
      status: "completed",
      timestamp: 200,
      providerNotice: null,
    },
  ]);
}

/** Whether the next step waits for the agent's install. */
function nextStepWaits(): boolean {
  const button = screen.getByRole("button", { name: NEXT_STEP });
  return button.getAttribute("aria-disabled") === "true";
}

/** The tab's computer answers every open read of its accounts with `list`. */
async function answerAccounts(
  client: QueryClient,
  list: ProvidersList,
): Promise<void> {
  const reads = client.getQueryCache().findAll({
    predicate: ({ queryKey }) => queryKey.includes("providers.list"),
  });
  expect(reads.length).toBeGreaterThan(0);
  act(() => {
    for (const { queryKey } of reads) client.setQueryData(queryKey, list);
  });
  // An answer reaches the page in a later turn of the clock.
  await settleLegendList();
}

/** The person's message, run on the account "Work". */
function ranOnWork(text: string): Message {
  const message = opening();
  if (message.role !== "user") throw new Error("expected the person's message");
  return {
    ...message,
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
      browserAnnotations: [],
    },
    sessionAnchor: {
      harnessId: "codex",
      hostId: CHAT_ARTIFACT.hostId,
      sessionId: "session-1",
      sessionWorkspaceSnapshot: {
        workspaceKind: "session-snapshot",
        primaryWorkspace: "/repo",
        secondaryWorkspaces: [],
      },
      codexTurnId: "turn-1",
      codexUserMessageId: "user-1",
      createdAt: 50,
      coveredUntilMessageId: null,
      profileId: WORK.profileId,
      labelSnapshot: "Work",
      accountUuid: null,
      accentColor: null,
    },
  };
}

beforeEach(() => {
  resetQueueEditTileTest();
  keptChatsHost.reset();
  tileHostClient.current = keptChatsHost.client;
  hostState.turnRunning = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, true);
});
afterEach(() => {
  cleanUpQueueEditTileTest();
  tileHostClient.current = null;
});

async function openChat(): Promise<QueryClient> {
  setLegendListScrollContainerScrollHeightOverride(700);
  const { queryClient } = renderChatTile();
  await screen.findByText("Host chat content");
  emitMessages([ranOnWork(FIRST_MESSAGE), botSend()]);
  await settleLegendList();
  await answerAccounts(queryClient, accounts([WORK, OTHER], []));
  await screen.findByText(FIRST_MESSAGE);
  await settleLegendList();
  expect(screen.queryByTestId("chat-tile-preparing")).toBeNull();
  keptChatsHost.takeReads();
  resetDraws();
  return queryClient;
}

/** Shows the chat, and has `look` at it before an effect can draw it again. */
function showAndLookAtOnce(look: () => void): void {
  act(() => {
    flushSync(() => setEvictedTilePaneVisible(true));
    look();
  });
}

describe("a chat's tile, when its task leaves the screen and returns", () => {
  it("is not drawn, nor is its body", async () => {
    await openChat();

    setEvictedTilePaneVisible(false);
    await settleLegendList();
    expect(draws).toEqual(NO_DRAWS);

    setEvictedTilePaneVisible(true);
    await settleLegendList();
    // Its folders were asked for again, and are as they were.
    expect(keptChatsHost.takeReads().map(({ method }) => method)).toEqual([
      "worktree.getBinding",
    ]);
    expect(draws).toEqual(NO_DRAWS);
    expect(screen.getByText(FIRST_MESSAGE)).toBeTruthy();
  });

  it("shows a message as it was changed meanwhile, in the draw that shows it", async () => {
    await openChat();
    setEvictedTilePaneVisible(false);
    emitMessages([ranOnWork("Can you check the tests?"), botSend()]);
    resetDraws();

    showAndLookAtOnce(() => {
      expect(screen.getByText("Can you check the tests?")).toBeTruthy();
      expect(screen.queryByText(FIRST_MESSAGE)).toBeNull();
    });
    expect(draws.tile).toBe(0);
  });

  it("says at once that an account removed meanwhile is gone", async () => {
    const client = await openChat();
    expect(screen.queryByText(/Ran on/)).toBeNull();
    setEvictedTilePaneVisible(false);
    await answerAccounts(client, accounts([OTHER], [WORK.profileId]));
    resetDraws();

    showAndLookAtOnce(() => {
      expect(screen.getByText("Ran on Work (removed)")).toBeTruthy();
    });
    expect(draws).toEqual(NO_DRAWS);
  });

  it("is not drawn while its agent is downloaded behind the screen, and is ready at once", async () => {
    const client = await openChat();
    emitMessages([ranOnWork(FIRST_MESSAGE), botSend(), offersNextStep()]);
    await settleLegendList();
    expect(nextStepWaits()).toBe(false);
    await answerAccounts(
      client,
      installing({ status: "downloading", percent: 10 }),
    );
    expect(nextStepWaits()).toBe(true);

    setEvictedTilePaneVisible(false);
    resetDraws();
    await answerAccounts(
      client,
      installing({ status: "downloading", percent: 80 }),
    );
    await answerAccounts(client, installing({ status: "installed" }));
    expect(draws).toEqual(NO_DRAWS);

    showAndLookAtOnce(() => expect(nextStepWaits()).toBe(false));
    expect(draws).toMatchObject({ tile: 0, body: 1 });
  });

  it("is not drawn for the end of a turn on its account, on screen or behind it", async () => {
    const client = await openChat();
    const usedAt = (at: number) =>
      accounts(
        [
          {
            ...WORK,
            usageUpdatedAt: at,
            rateLimitStatus: "near_limit",
            rateLimitLimitedScopes: [{ family: null, severity: "near_limit" }],
          },
          OTHER,
        ],
        [],
      );

    await answerAccounts(client, usedAt(1_000));
    expect(draws).toEqual(NO_DRAWS);

    setEvictedTilePaneVisible(false);
    await answerAccounts(client, usedAt(2_000));
    expect(draws).toEqual(NO_DRAWS);
  });
});
