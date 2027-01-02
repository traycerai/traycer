import {
  TASK_ID,
  BOT_ID,
  OWNER_ID,
  localHostId as HOST_ID,
  type Mounted,
  mountScenario,
  scenarioOf,
} from "./bot-settings-dialog-support";
import { expect, it, onTestFinished, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { signIn } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  lookupRow,
  rowsAnswer,
  type LookupParams,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import { mountWriteGateFleet } from "@/lib/host/test-support/write-gate-fleet";
import { releaseOpenEpicSession } from "@/lib/registries/epic-session-registry";
import { useRenameCanvasTab } from "@/components/epic-canvas/canvas/use-rename-canvas-tab";
import { useAuthStore } from "@/stores/auth/auth-store";
import { epicMutationKeys } from "@/lib/query-keys";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";

const name = "Moss Friend";
const warning = "Couldn't rename it. Save again to retry.";
const bot = {
  ...lookupRow(BOT_ID, {
    ownerUserId: "env_01HZX3K7M8N9P0Q1R2S3T4V5W6",
    title: "",
    chatKind: "bot",
    publicId: null,
  }),
  ownerEpoch: 0,
};

function push(store: Mounted["store"], row: typeof bot) {
  const { docResident: _home, evicted: _evicted, ...record } = row;
  const delta = { kind: "upsert" as const, epicId: TASK_ID, record };
  store.getState().applyChatRecordDeltas([delta]);
  store.getState().applyChatRecordRefDeltas([delta], OWNER_ID);
}

async function saveName(first: "stream" | "list", alongside: React.ReactNode) {
  signIn(OWNER_ID);
  const answer = Promise.withResolvers<LookupReply>();
  const read = vi.fn((_params: LookupParams) => answer.promise);
  const mounted = mountScenario(
    scenarioOf([], {
      alongside,
      listRecords: read,
      serve(store) {
        // The first whole list was sent before the bot arrived. It must
        // still lose its race to a push, even at the same revision.
        const { chatRecordRefs, peekChatIngestSeq } = store.getState();
        const issuedAtSeq = peekChatIngestSeq();
        if (first === "stream") push(store, bot);
        store.getState().applyChatRecordSnapshot({
          revision: null,
          supported: false,
          answerSequence: 1,
          rows: [bot],
          issuedAtSeq,
          refsIssuedAtSeq: chatRecordRefs.seq,
          publicIdStated: true,
          askedForViewer: OWNER_ID,
          kept: [],
          ended: [],
        });
        if (first === "list") push(store, bot);
      },
    }),
  );
  onTestFinished(() => {
    answer.resolve(rowsAnswer({ undecided: [BOT_ID] }));
    releaseOpenEpicSession(TASK_ID);
  });
  const { store } = mounted;
  expect(store.getState().chats.byId[BOT_ID].docResident).toBe(
    first === "list" ? false : null,
  );
  await userEvent
    .setup()
    .click(await screen.findByRole("tab", { name: "Profile" }));
  fireEvent.change(screen.getByLabelText("Name"), {
    target: { value: " Moss Friend " },
  });
  const readsBeforeSave = read.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  // Keep this press's own mutation even if switching accounts closes the dialog.
  const save = mounted.queryClient.getMutationCache().find({
    mutationKey: epicMutationKeys.saveBotSettings(),
  });
  if (!save) throw new Error("Save did not start");
  if (first === "stream") {
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    expect(read).toHaveBeenCalledWith({
      epicId: TASK_ID,
      hasDocReplica: false,
      knownRevision: null,
      select: { kind: "ids", ids: [BOT_ID] },
    });
  }
  const renamesBeforeAnswer = mounted.renames.slice();
  const checkSave = async (failedFields: readonly string[]) => {
    await waitFor(() => expect(save.state.status).toBe("success"));
    expect(save.state.data).toEqual(failedFields);
    expect(readsBeforeSave).toBe(0);
    if (first === "stream") expect(renamesBeforeAnswer).toEqual([]);
  };
  return { ...mounted, answer, read, checkSave };
}

it("sends immediately when the list won the race", async () => {
  const { read, renames, checkSave } = await saveName("list", null);
  await checkSave([]);
  expect(renames).toEqual([name]);
  expect(read).not.toHaveBeenCalled();
});

it.each([false, true])(
  "uses one answer without replacing the stream row (automatic title during Save: %s)",
  async (automatic) => {
    setPhoneLayoutOnly(automatic);
    onTestFinished(() => setPhoneLayoutOnly(false));
    const { store, answer, read, renames, checkSave } = await saveName(
      "stream",
      null,
    );
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel.hasAttribute("disabled")).toBe(true);
    fireEvent.click(cancel);
    if (automatic)
      act(() => push(store, { ...bot, revision: 2, title: "Automatic title" }));
    act(() => answer.resolve(rowsAnswer({ chats: [bot] })));
    await checkSave([]);
    expect(renames).toEqual([name]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(store.getState().chatRecords.byId[BOT_ID]).toMatchObject({
      title: automatic ? "Automatic title" : "",
      docResident: null,
    });
    expect(screen.queryByText(warning)).toBeNull();
  },
);

it.each([
  "read failed",
  "computer gone",
  "other owner",
  "other computer",
  "other epoch",
  "document",
  "moving",
  "epoch changed",
  "session released",
])("does not send a rename after %s", async (reason) => {
  const { store, answer, read, renames, checkSave } = await saveName(
    "stream",
    null,
  );
  act(() => {
    if (reason === "read failed")
      return answer.reject(new Error("Read failed"));
    if (reason === "computer gone") {
      mountWriteGateFleet({
        servedBy: "cloud",
        computers: { [HOST_ID]: "offline" },
      });
      return;
    }
    if (reason === "session released") releaseOpenEpicSession(TASK_ID);
    if (reason === "epoch changed")
      push(store, { ...bot, revision: 2, ownerEpoch: 1 });
    answer.resolve(
      rowsAnswer({
        chats: [
          {
            ...bot,
            ownerUserId:
              reason === "other owner" ? "another-owner" : bot.ownerUserId,
            originHostId: reason === "other computer" ? "elsewhere" : HOST_ID,
            ownerEpoch: reason === "other epoch" ? 1 : 0,
            docResident: reason === "document",
            pendingMove: reason === "moving",
          },
        ],
      }),
    );
  });
  await checkSave(["Name"]);
  expect(await screen.findByText(warning)).toBeTruthy();
  expect(renames).toEqual([]);
  expect(read).toHaveBeenCalledTimes(1);
});

it("refuses the old press if the viewer context changes and returns", async () => {
  const { answer, renames, checkSave } = await saveName("stream", null);
  // A full profile switch also clears the record refs. Keep the same copy
  // here so the viewer check has to reject the answer on its own.
  const { contextMetadata } = useAuthStore.getState();
  act(() => {
    useAuthStore.setState({
      contextMetadata: { userId: "another-viewer", username: "Another" },
    });
    useAuthStore.setState({ contextMetadata });
    answer.resolve(rowsAnswer({ chats: [bot] }));
  });
  await checkSave(["Name"]);
  expect(renames).toEqual([]);
});

it("drops the waiting rename when changing accounts closes the editor", async () => {
  const { answer, renames, checkSave } = await saveName("stream", null);
  signIn("another-viewer");
  signIn(OWNER_ID);
  act(() => answer.resolve(rowsAnswer({ chats: [bot] })));
  await checkSave(["Name"]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(renames).toEqual([]);
});

it("never sends the old press over a newer tab rename", async () => {
  const tab = Promise.withResolvers<() => void>();
  function OtherPane() {
    const rename = useRenameCanvasTab(TASK_ID, "other-pane");
    tab.resolve(() =>
      rename(
        {
          type: "chat",
          id: BOT_ID,
          hostId: HOST_ID,
          name: "",
          instanceId: BOT_ID,
        },
        "Later name",
        null,
      ),
    );
    return null;
  }
  const { answer, renames, read, store, checkSave } = await saveName(
    "stream",
    <OtherPane />,
  );
  const commit = await tab.promise;
  act(() => {
    store.getState().applyChatRecords([bot], null);
    commit();
  });
  await waitFor(() => expect(renames).toContain("Later name"));
  act(() => answer.resolve(rowsAnswer({ chats: [bot] })));
  await checkSave(["Name"]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(renames).toEqual(["Later name"]);
});
