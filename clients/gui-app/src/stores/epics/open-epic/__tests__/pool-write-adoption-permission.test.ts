import { afterEach, beforeEach, expect, it } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import { PoolReplacementAbandonedWriteError } from "@/lib/local-epic-write-outcome";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  ADOPTION_ARTIFACT_ID,
  ADOPTION_BASE_TITLE,
  openPoolWriteAdoptionFixture,
} from "../test-support/pool-write-adoption-fixture";

const TASK_ID = "pool-write-adoption-permission-task";
const VIEWER = "pool-write-adoption-permission-viewer";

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

it("checks the successor's new grant before the second carried write sends", async () => {
  const reply = Promise.withResolvers<{ hostId: string }>();
  const firstStarted = Promise.withResolvers<void>();
  const outgoingSends: string[] = [];
  const successorSends: string[] = [];
  const outgoing = openPoolWriteAdoptionFixture({
    epicId: TASK_ID,
    userId: VIEWER,
    epoch: "permission-outgoing",
    write: (commandId) => {
      outgoingSends.push(commandId);
      return Promise.resolve({ hostId: POOL_HOST_ID });
    },
  });
  const successor = openPoolWriteAdoptionFixture({
    epicId: TASK_ID,
    userId: VIEWER,
    epoch: "permission-successor",
    write: (commandId, intent) => {
      successorSends.push(commandId);
      if (intent.kind !== "update-epic-title") {
        return Promise.resolve({ hostId: POOL_HOST_ID });
      }
      firstStarted.resolve();
      return reply.promise;
    },
  });
  const registry = __getOpenEpicRegistryForTests();
  registry.acquire(TASK_ID, () => outgoing.handle);
  const state = outgoing.handle.store.getState();
  try {
    outgoing.pause();
    const first = state.submitWriteCommand({
      kind: "update-epic-title",
      title: "First carried title",
      updatedAt: 30,
    });
    if (first === "busy") throw new Error("Expected the task title to be idle");
    const firstId = await first;
    if (firstId === null) throw new Error("Expected a queued title command");
    const second = state.submitWriteCommand({
      kind: "rename-artifact",
      artifactId: ADOPTION_ARTIFACT_ID,
      title: "Second carried title",
    });
    if (second === "busy")
      throw new Error("Expected the artifact title to be idle");
    const secondId = await second;
    if (secondId === null)
      throw new Error("Expected a queued artifact command");

    const outcomes = Promise.allSettled([
      state.waitForWriteCommand(firstId),
      state.waitForWriteCommand(secondId),
    ]);
    outgoing.fence();
    expect(
      registry.replaceMounted(TASK_ID, outgoing.handle, successor.handle, {
        hostStamp: null,
        ownerIdentityKey: null,
        editsTransferredToReplacement: false,
        poolRecovery: true,
      }),
    ).toBe(true);
    await firstStarted.promise;

    successor.loseWriteGrant();
    await successor.handle.flush();
    expect(successor.handle.store.getState()).toMatchObject({
      permissionRole: null,
      connectionStatus: "open",
      snapshotLoaded: true,
      epic: { title: ADOPTION_BASE_TITLE },
      artifacts: {
        byId: {
          [ADOPTION_ARTIFACT_ID]: {
            title: "Original artifact title",
          },
        },
      },
    });
    reply.resolve({ hostId: POOL_HOST_ID });
    await reply.promise;

    const [firstOutcome, secondOutcome] = await outcomes;
    expect(firstOutcome).toMatchObject({
      status: "fulfilled",
      value: { commandId: firstId },
    });
    expect(secondOutcome.status).toBe("rejected");
    const refusal: unknown =
      secondOutcome.status === "rejected" ? secondOutcome.reason : null;
    expect(refusal).toBeInstanceOf(PoolReplacementAbandonedWriteError);
    expect(successor.handle.store.getState().writeCommands).toContainEqual(
      expect.objectContaining({ commandId: secondId, state: "abandoned" }),
    );
    expect(outgoingSends).toEqual([]);
    expect(successorSends).toEqual([firstId]);
  } finally {
    reply.resolve({ hostId: POOL_HOST_ID });
    outgoing.handle.dispose();
    successor.handle.dispose();
  }
});
