import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "./open-store-for-test";
import type { EpicWriteCommandIntent } from "../runtime/epic-write-command";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
  type LaneSessionDriver,
} from "./lane-session-fixture";

export interface EditableEpicSessionFixture {
  readonly handle: OpenedStoreForTest;
  /** Serves later rows on the session's records lane. */
  readonly lanes: LaneSessionDriver;
  release(): void;
}

export function registerEditableEpicSession(input: {
  readonly epicId: string;
  readonly title: string;
  readonly userId: string | null;
  readonly hostId: string;
  readonly writes: EpicWriteCommandIntent[];
  readonly deferWriteCompletion?: boolean;
  readonly writeCommandReply?: (
    commandId: string,
    intent: EpicWriteCommandIntent,
  ) => Promise<{ readonly hostId: string }>;
}): EditableEpicSessionFixture {
  const driver = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: input.epicId,
        title: input.title,
        permissionRole: "owner",
      }),
    ),
  });
  const handle = openStoreForTestAtHost(
    {
      epicId: input.epicId,
      userId: input.userId,
      factories: driver.factories,
      writeCommand: (commandId, intent) => {
        input.writes.push(intent);
        if (input.deferWriteCompletion === true) {
          return new Promise<{ readonly hostId: string }>(() => undefined);
        }
        if (input.writeCommandReply !== undefined) {
          return input.writeCommandReply(commandId, intent);
        }
        return Promise.resolve({ hostId: input.hostId });
      },
    },
    input.hostId,
  );
  driver.serve(laneTask({ title: input.title, permissionRole: "owner" }));
  const registry = __getOpenEpicRegistryForTests();
  registry.acquire(input.epicId, () => handle);
  return {
    handle,
    lanes: driver,
    release: () => registry.release(input.epicId, "discard", null),
  };
}
