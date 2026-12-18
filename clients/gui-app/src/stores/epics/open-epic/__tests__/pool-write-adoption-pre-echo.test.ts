import { afterEach, beforeEach, expect, it } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { PoolReplacementAbandonedWriteError } from "@/lib/local-epic-write-outcome";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenEpicStoreHandle } from "../store";
import type { EpicWriteCommandIntent } from "../runtime/epic-write-command";
import { openPoolWriteAdoptionFixture } from "../test-support/pool-write-adoption-fixture";

const TASK_ID = "pre-echo-write-adoption-task";
const VIEWER = "pre-echo-write-adoption-viewer";
const CHILD_ID = "carried-child";
const ROOT_ID = "carried-delete-root";

type SentWrite = {
  readonly commandId: string;
  readonly intent: EpicWriteCommandIntent;
};

function openFixture(
  epoch: string,
  write: (
    commandId: string,
    intent: EpicWriteCommandIntent,
  ) => Promise<{ hostId: string }>,
) {
  return openPoolWriteAdoptionFixture({
    epoch,
    epicId: TASK_ID,
    userId: VIEWER,
    artifactIds: [CHILD_ID, ROOT_ID],
    write,
  });
}

function swapPoolSession(
  outgoing: OpenEpicStoreHandle,
  successor: OpenEpicStoreHandle,
): void {
  expect(
    __getOpenEpicRegistryForTests().replaceMounted(
      TASK_ID,
      outgoing,
      successor,
      {
        hostStamp: null,
        ownerIdentityKey: null,
        editsTransferredToReplacement: false,
        poolRecovery: true,
      },
    ),
  ).toBe(true);
}

async function submit(
  handle: OpenEpicStoreHandle,
  intent: EpicWriteCommandIntent,
): Promise<string> {
  const submission = handle.store.getState().submitWriteCommand(intent);
  if (submission === "busy") throw new Error("Expected an idle write field");
  const commandId = await submission;
  if (commandId === null) throw new Error("Expected a queued write");
  return commandId;
}

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: VIEWER, userName: "Test viewer", email: "viewer@example.com" },
      { userId: VIEWER, username: "test-viewer" },
      [],
    );
});

afterEach(() => {
  __getOpenEpicRegistryForTests().disposeAll();
  useAuthStore.getState().setSignedOut();
});

it("refuses a carried delete whose cascade changed in an earlier write awaiting its echo", async () => {
  const upstreamSends: SentWrite[] = [];
  const successorSends: SentWrite[] = [];
  const reply = Promise.withResolvers<{ hostId: string }>();
  const started = Promise.withResolvers<void>();
  const recordUpstreamSend = (
    commandId: string,
    intent: EpicWriteCommandIntent,
  ) => {
    upstreamSends.push({ commandId, intent });
    return Promise.resolve({ hostId: POOL_HOST_ID });
  };
  const source = openFixture("move-source", recordUpstreamSend);
  const middle = openFixture("move-before-send", recordUpstreamSend);
  const successor = openFixture(
    "move-and-delete-successor",
    (commandId, intent) => {
      successorSends.push({ commandId, intent });
      if (intent.kind === "reparent-artifact") {
        started.resolve();
        return reply.promise;
      }
      return Promise.resolve({ hostId: POOL_HOST_ID });
    },
  );
  const registry = __getOpenEpicRegistryForTests();
  registry.acquire(TASK_ID, () => source.handle);
  try {
    source.pause();
    const move: EpicWriteCommandIntent = {
      kind: "reparent-artifact",
      artifactId: CHILD_ID,
      parentId: ROOT_ID,
    };
    const moveId = await submit(source.handle, move);
    const moveOutcome = source.handle.store
      .getState()
      .waitForWriteCommand(moveId);
    void moveOutcome.catch(() => undefined);

    // Keep the middle worker transport held before it receives activation.
    // Its adopted move must remain unstamped for the new Delete to capture.
    middle.pause();
    source.fence();
    swapPoolSession(source.handle, middle.handle);
    await middle.handle.flush();
    expect(middle.handle.store.getState()).toMatchObject({
      writeCommands: [
        { commandId: moveId, state: "pending", delivery: "queued" },
      ],
      artifacts: { byId: { [CHILD_ID]: { parentId: null } } },
    });

    const removeId = await submit(middle.handle, {
      kind: "delete-artifact",
      artifactId: ROOT_ID,
    });
    const settled = Promise.allSettled([
      moveOutcome,
      middle.handle.store.getState().waitForWriteCommand(removeId),
    ]);
    middle.fence();
    expect(
      middle.handle.store.getState().poolReplacementWriteEvidence,
    ).toMatchObject([
      {
        command: { commandId: moveId },
        dispatch: "not-sent",
        baseline: { kind: "reparent-artifact" },
      },
      {
        command: { commandId: removeId },
        dispatch: "not-sent",
        baseline: { kind: "delete-artifact", descendants: [] },
      },
    ]);
    swapPoolSession(middle.handle, successor.handle);

    // The write reply lands the move overlay while the successor's records
    // lane still describes two roots. No move echo is emitted by this fixture.
    await started.promise;
    expect(
      successor.handle.store.getState().artifacts.byId[CHILD_ID].parentId,
    ).toBe(ROOT_ID);
    reply.resolve({ hostId: POOL_HOST_ID });
    const [moveResult, deleteResult] = await settled;
    expect(moveResult).toMatchObject({
      status: "fulfilled",
      value: { commandId: moveId, state: "committed" },
    });
    // The guard-removed run reaches the ordinary delete stamp and sends.
    expect(upstreamSends).toEqual([]);
    expect({
      sends: successorSends,
      deleteStatus: deleteResult.status,
    }).toEqual({
      sends: [{ commandId: moveId, intent: move }],
      deleteStatus: "rejected",
    });
    const refusal: unknown =
      deleteResult.status === "rejected" ? deleteResult.reason : null;
    expect(refusal).toBeInstanceOf(PoolReplacementAbandonedWriteError);
    expect(successor.handle.store.getState().writeCommands).toContainEqual(
      expect.objectContaining({ commandId: removeId, state: "abandoned" }),
    );
  } finally {
    reply.resolve({ hostId: POOL_HOST_ID });
    source.handle.dispose();
    middle.handle.dispose();
    successor.handle.dispose();
  }
});
