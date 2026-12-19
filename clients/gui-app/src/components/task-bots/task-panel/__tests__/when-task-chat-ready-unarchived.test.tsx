import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { toast } from "sonner";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { attachChatLookupTransport } from "@/lib/chats/ensure-chats-held";
import {
  allAbsent,
  createLookupHost,
  LOOKUP_VIEWER,
  lookupFailure,
  lookupRow,
  openLookupSession,
  signInLookupViewer,
  type LookupHost,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { whenTaskChatReady } from "../when-task-chat-ready";

/** The task `openLookupSession` opens. */
const TASK = "epic-lookups";
const UNAVAILABLE = "Couldn't open the chat: it isn't available.";

let session: OpenedStoreForTest;
let host: LookupHost;
let detach: () => void;
let toastError: MockInstance<typeof toast.error>;

beforeEach(() => {
  signInLookupViewer(LOOKUP_VIEWER);
  session = openLookupSession();
  session.store.setState({ chatRecordListAuthoritative: true });
  host = createLookupHost(13, LOOKUP_VIEWER);
  detach = attachChatLookupTransport(session.store, host.transport);
  __getOpenEpicRegistryForTests().acquire(TASK, () => session);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.getState().openEpicTab(TASK, "Task");
  toastError = vi.spyOn(toast, "error");
});

afterEach(() => {
  toastError.mockRestore();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __getOpenEpicRegistryForTests().disposeAll();
  detach();
  session.dispose();
  host.queryClient.clear();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
});

describe("waiting for a chat of a task that lists only its unarchived chats", () => {
  it.each([
    ["a chat the host has no row of", allAbsent],
    [
      "an id that names no chat",
      (ids: readonly string[]): LookupReply => ({
        kind: "rows",
        chats: [],
        absent: [],
        notChat: [...ids],
      }),
    ],
    [
      "a read the host refuses",
      (): LookupReply => {
        throw lookupFailure("FORBIDDEN");
      },
    ],
  ] as const)(
    "ends at once and says the chat isn't available once its read found %s, and a row that lands later opens nothing",
    async (_name, answer) => {
      host.answer = answer;
      const open = vi.fn();

      whenTaskChatReady(TASK, "chat-wanted", open, {
        message: "Couldn't open the chat: it took too long to load.",
        retry: vi.fn(),
      });

      await vi.waitFor(() => {
        expect(toastError).toHaveBeenCalledExactlyOnceWith(UNAVAILABLE, {
          id: `task-chat-ready:${TASK}`,
        });
      });
      session.store
        .getState()
        .applyChatRecords(
          [lookupRow("chat-wanted", { chatKind: "bot" })],
          null,
        );
      await vi.waitFor(() => {
        expect(
          Object.hasOwn(session.store.getState().chats.byId, "chat-wanted"),
        ).toBe(true);
      });

      expect(open).not.toHaveBeenCalled();
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(host.requests).toEqual([["chat-wanted"]]);
    },
  );
});
