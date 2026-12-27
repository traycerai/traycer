import type { ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  readAddressServingHost,
  useAddressServingHost,
} from "@/lib/chats/address-open-serving";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import { PoolChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import {
  chatHostEntry,
  directoryOf,
  publishChatHostLease,
  type ChatHostKind,
} from "@/lib/chats/test-support/chat-hosts";
import {
  evictFromList,
  openListedEpic,
} from "@/lib/chats/test-support/listed-epic";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";

const CHAT: ChatServingKey = {
  hostId: "host-chat",
  epicId: "epic-1",
  chatId: "chat-1",
};
const OWNER_USER_ID = "user-owner";
const LISTING_HOST_ID = "host-listing";
const CHAT_KEY = chatRecordKey(OWNER_USER_ID, CHAT.hostId, CHAT.chatId);

const state = vi.hoisted(
  (): {
    entry: HostDirectoryEntry | null;
    directory: HostDirectoryService | null;
    sessionHostIds: Set<string>;
  } => ({ entry: null, directory: null, sessionHostIds: new Set() }),
);

vi.mock("@/lib/host", () => ({
  useHostBinding: () =>
    state.directory === null ? null : { directory: state.directory },
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => state.entry,
}));

vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentArmChats: () => [],
  readTaskEnvironmentArmChats: () => [],
}));

vi.mock(
  "@traycer-clients/shared/host-transport/remote",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote")
    >()),
    hasReadyRemoteSession: (hostId: string) => state.sessionHostIds.has(hostId),
  }),
);

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () => actual.createHostRpcTierPlan(poolEntry),
    };
  },
);

interface Case {
  readonly when: string;
  readonly running: boolean;
  /** The host whose list the open task holds. */
  readonly listHostId: string;
  readonly list: "dropped" | "with a copy" | "without a copy" | "not at all";
  readonly expected: string | null;
}

const CASES: ReadonlyArray<Case> = [
  {
    when: "its host runs and has it",
    running: true,
    listHostId: CHAT.hostId,
    list: "without a copy",
    expected: CHAT.hostId,
  },
  {
    when: "its host runs, although another host's list states no copy",
    running: true,
    listHostId: LISTING_HOST_ID,
    list: "without a copy",
    expected: CHAT.hostId,
  },
  {
    when: "its host runs and dropped it",
    running: true,
    listHostId: CHAT.hostId,
    list: "dropped",
    expected: POOL_HOST_ID,
  },
  {
    when: "its host is away and the list states its copy",
    running: false,
    listHostId: LISTING_HOST_ID,
    list: "with a copy",
    expected: POOL_HOST_ID,
  },
  {
    when: "its host is away and the list does not hold it",
    running: false,
    listHostId: LISTING_HOST_ID,
    list: "not at all",
    expected: POOL_HOST_ID,
  },
  {
    when: "its host is away and the list holds it without a copy",
    running: false,
    listHostId: LISTING_HOST_ID,
    list: "without a copy",
    expected: null,
  },
  {
    when: "its host is away and the list, that host's own, states no copy",
    running: false,
    listHostId: CHAT.hostId,
    list: "without a copy",
    expected: POOL_HOST_ID,
  },
];

function openTask({ listHostId, list }: Case) {
  const epic = openListedEpic(CHAT.epicId, listHostId);
  if (list === "dropped") evictFromList(epic, CHAT.chatId);
  if (list === "with a copy" || list === "without a copy") {
    epic.store.setState((held) => ({
      chatRecordRefs: {
        ...held.chatRecordRefs,
        byKey: {
          [CHAT_KEY]: {
            chatId: CHAT.chatId,
            ownerUserId: OWNER_USER_ID,
            hostId: CHAT.hostId,
            ownerEpoch: 1,
            title: "Chat",
            publicId: null,
            pendingMove: false,
            listedHarnessId: null,
            runSettingsSummary: null,
            deltaSeq: null,
          },
        },
      },
    }));
  }
  if (list === "with a copy") {
    epic.store.setState({
      chatRecordHeads: {
        [CHAT_KEY]: {
          headSha256: "a".repeat(64),
          publishedAt: 1,
          throughRecordSeq: 1,
        },
      },
    });
  }
  return epic;
}

describe("the host that answers for a chat opened by its address", () => {
  afterEach(() => {
    cleanup();
    state.entry = null;
    state.directory = null;
    state.sessionHostIds.clear();
  });

  const KINDS: ReadonlyArray<ChatHostKind> = [
    "another computer",
    "a personal sandbox",
    "a team's sandbox",
  ];

  describe.each(KINDS)("on %s", (kind) => {
    it.each(CASES)("is $expected when $when", (at) => {
      const entry = chatHostEntry(kind, CHAT.hostId, at.running);
      state.entry = entry;
      state.directory = directoryOf(entry);
      if (at.running) state.sessionHostIds.add(CHAT.hostId);
      publishChatHostLease(entry, at.running);
      const epic = openTask(at);
      const witness = new PoolChatServingWitness();

      const { result } = renderHook(
        () =>
          useAddressServingHost({
            chat: CHAT,
            ownerUserId: OWNER_USER_ID,
            listedStore: epic.store,
            listHostId: at.listHostId,
          }),
        {
          wrapper: ({ children }: { readonly children: ReactNode }) => (
            <EpicSessionContext value={epic}>
              <ChatServingWitnessContext value={witness}>
                {children}
              </ChatServingWitnessContext>
            </EpicSessionContext>
          ),
        },
      );

      expect(result.current).toBe(at.expected);
      expect(
        readAddressServingHost({
          chat: CHAT,
          ownerUserId: OWNER_USER_ID,
          facts: {
            listedStore: epic.store,
            listHostId: at.listHostId,
            witness,
          },
          directory: state.directory,
        }),
      ).toBe(at.expected);
      witness.dispose();
    });
  });
});
