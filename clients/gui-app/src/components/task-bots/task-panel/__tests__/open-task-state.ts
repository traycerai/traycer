import { act } from "@testing-library/react";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";

/** The open task's connection, as its store reports it. */
export function setConnection(epicId: string, status: "open" | "closed"): void {
  const handle = __getOpenEpicRegistryForTests().peek(epicId);
  if (handle === null) throw new Error(`${epicId} is not warm`);
  act(() => {
    handle.store.setState({ connectionStatus: status });
  });
}

/** The open task's data update finishes with `ownerUserId`'s `chatIds` set aside. */
export function setAsideChats(
  epicId: string,
  ownerUserId: string,
  chatIds: ReadonlyArray<string>,
): void {
  const handle = __getOpenEpicRegistryForTests().peek(epicId);
  if (handle === null) throw new Error(`${epicId} is not warm`);
  act(() => {
    handle.store.setState({
      chatMigration: {
        generation: "generation-1",
        seq: 1,
        result: {
          runId: 1,
          quiet: false,
          outcome: "done",
          reason: null,
          kindlessAreUpdating: false,
          chatCreateReadiness: "ready",
          uncheckedChatIds: [],
          setAsideChatIds: chatIds.map((chatId) => ({ ownerUserId, chatId })),
          counts: {
            labelled: 0,
            unchecked: 0,
            setAside: chatIds.length,
            waiting: 0,
          },
        },
        lastFinished: null,
      },
    });
  });
}
