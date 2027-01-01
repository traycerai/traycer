import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { CommandSendFailure } from "@traycer-clients/shared/replica-runtime";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { PoolReplacementAbandonedWriteError } from "@/lib/local-epic-write-outcome";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenEpicStoreHandle } from "../store";
import type { EpicWriteCommandIntent } from "../runtime/epic-write-command";
import type { DeleteAdoptionWitness } from "../runtime/epic-write-adoption-baseline";
import { openPoolWriteAdoptionFixture } from "../test-support/pool-write-adoption-fixture";

const TASK_ID = "dependent-write-adoption-task";
const VIEWER = "dependent-write-adoption-viewer";
const PARENT_ID = "parent";
const CHILD_ID = "child";
const OTHER_ID = "other";
const ALTERNATE_ID = "alternate";
const MANUAL_RETRY_FAILURE: CommandSendFailure = {
  kind: "queued",
  reason: "E_IDEMPOTENCY_CACHE_SATURATED",
  boundedRetry: false,
  retryAfterMs: null,
};

type SentWrite = {
  readonly commandId: string;
  readonly intent: EpicWriteCommandIntent;
};

function openFixture(
  epoch: string,
  artifactIds: readonly string[],
  write:
    | ((
        commandId: string,
        intent: EpicWriteCommandIntent,
      ) => Promise<{ readonly hostId: string } | CommandSendFailure>)
    | undefined,
  initialParents: Readonly<Record<string, string | null>> | undefined,
) {
  const writeCommand =
    write ?? (() => Promise.resolve({ hostId: POOL_HOST_ID }));
  return openPoolWriteAdoptionFixture({
    epoch,
    epicId: TASK_ID,
    userId: VIEWER,
    artifactIds,
    ...(initialParents === undefined ? {} : { initialParents }),
    write: writeCommand,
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

it("does not carry a queued selection delete into a replacement pool session", async () => {
  const successorWrite = vi.fn(() => Promise.resolve({ hostId: POOL_HOST_ID }));
  const source = openFixture(
    "selection-source",
    [PARENT_ID],
    undefined,
    undefined,
  );
  const successor = openFixture(
    "selection-successor",
    [PARENT_ID],
    successorWrite,
    undefined,
  );
  __getOpenEpicRegistryForTests().acquire(TASK_ID, () => source.handle);
  try {
    source.pause();
    const commandId = await submit(source.handle, {
      kind: "delete-artifact",
      artifactId: PARENT_ID,
      fromSelection: true,
    });
    const outcome = source.handle.store
      .getState()
      .waitForWriteCommand(commandId);
    const abandoned = expect(outcome).rejects.toBeInstanceOf(
      PoolReplacementAbandonedWriteError,
    );
    source.fence();
    swapPoolSession(source.handle, successor.handle);

    await abandoned;
    expect(successorWrite).not.toHaveBeenCalled();
    expect(
      successor.handle.store.getState().artifacts.byId[PARENT_ID],
    ).toBeDefined();
  } finally {
    source.handle.dispose();
    successor.handle.dispose();
  }
});

const structuralPairs: readonly {
  readonly name: string;
  readonly artifactIds: readonly string[];
  readonly initialParents?: Readonly<Record<string, string | null>>;
  readonly predecessor: EpicWriteCommandIntent;
  readonly dependent: EpicWriteCommandIntent;
}[] = [
  {
    name: "Move then Delete",
    artifactIds: [PARENT_ID, CHILD_ID],
    predecessor: {
      kind: "reparent-artifact",
      artifactId: CHILD_ID,
      parentId: PARENT_ID,
    },
    dependent: { kind: "delete-artifact", artifactId: PARENT_ID },
  },
  {
    name: "Delete descendant then Delete ancestor",
    artifactIds: [PARENT_ID, CHILD_ID],
    initialParents: { [CHILD_ID]: PARENT_ID },
    predecessor: { kind: "delete-artifact", artifactId: CHILD_ID },
    dependent: { kind: "delete-artifact", artifactId: PARENT_ID },
  },
  {
    name: "Move then Move",
    artifactIds: [PARENT_ID, CHILD_ID],
    initialParents: { [CHILD_ID]: PARENT_ID },
    predecessor: {
      kind: "reparent-artifact",
      artifactId: CHILD_ID,
      parentId: null,
    },
    dependent: {
      kind: "reparent-artifact",
      artifactId: PARENT_ID,
      parentId: CHILD_ID,
    },
  },
];

it.each(structuralPairs)(
  "carries the original dependent witness for $name",
  async ({ artifactIds, initialParents, predecessor, dependent }) => {
    const upstreamSends: SentWrite[] = [];
    const successorSends: SentWrite[] = [];
    const predecessorReply = Promise.withResolvers<{
      readonly hostId: string;
    }>();
    const predecessorStarted = Promise.withResolvers<void>();
    let predecessorId = "";
    const source = openFixture(
      "dependent-source",
      artifactIds,
      (commandId, intent) => {
        upstreamSends.push({ commandId, intent });
        return Promise.resolve({ hostId: POOL_HOST_ID });
      },
      initialParents,
    );
    const successor = openFixture(
      "dependent-successor",
      artifactIds,
      (commandId, intent) => {
        successorSends.push({ commandId, intent });
        if (commandId === predecessorId) {
          predecessorStarted.resolve();
          return predecessorReply.promise;
        }
        return Promise.resolve({ hostId: POOL_HOST_ID });
      },
      initialParents,
    );
    const registry = __getOpenEpicRegistryForTests();
    registry.acquire(TASK_ID, () => source.handle);
    try {
      source.pause();
      predecessorId = await submit(source.handle, predecessor);
      const dependentId = await submit(source.handle, dependent);
      const outcomes = Promise.allSettled([
        source.handle.store.getState().waitForWriteCommand(predecessorId),
        source.handle.store.getState().waitForWriteCommand(dependentId),
      ]);
      source.fence();

      const evidence =
        source.handle.store.getState().poolReplacementWriteEvidence;
      expect(evidence).toMatchObject([
        {
          command: { commandId: predecessorId },
          dispatch: "not-sent",
          baseline: { kind: predecessor.kind },
        },
        {
          command: { commandId: dependentId },
          dispatch: "not-sent",
          baseline: {
            kind: "dependent",
            witness: { kind: dependent.kind },
            predecessorIds: [predecessorId],
          },
        },
      ]);

      swapPoolSession(source.handle, successor.handle);
      await predecessorStarted.promise;
      expect(successorSends).toEqual([
        { commandId: predecessorId, intent: predecessor },
      ]);
      expect(upstreamSends).toEqual([]);

      predecessorReply.resolve({ hostId: POOL_HOST_ID });
      const [predecessorOutcome, dependentOutcome] = await outcomes;
      expect(predecessorOutcome).toMatchObject({
        status: "fulfilled",
        value: { commandId: predecessorId, state: "committed" },
      });
      expect(dependentOutcome).toMatchObject({
        status: "fulfilled",
        value: { commandId: dependentId, state: "committed" },
      });
      expect(successorSends).toEqual([
        { commandId: predecessorId, intent: predecessor },
        { commandId: dependentId, intent: dependent },
      ]);
    } finally {
      predecessorReply.resolve({ hostId: POOL_HOST_ID });
      source.handle.dispose();
      successor.handle.dispose();
    }
  },
);

it("checks dependent prefix membership and ordering through the worker bridge", async () => {
  const artifactIds = [PARENT_ID, CHILD_ID, OTHER_ID];
  const source = openFixture(
    "bridge-prefix-source",
    artifactIds,
    undefined,
    undefined,
  );
  const validTarget = openFixture(
    "bridge-prefix-valid-target",
    artifactIds,
    undefined,
    undefined,
  );
  const missingTarget = openFixture(
    "bridge-prefix-missing-target",
    artifactIds,
    undefined,
    undefined,
  );
  const reverseTarget = openFixture(
    "bridge-prefix-reverse-target",
    artifactIds,
    undefined,
    undefined,
  );
  try {
    source.pause();
    const firstId = await submit(source.handle, {
      kind: "reparent-artifact",
      artifactId: CHILD_ID,
      parentId: PARENT_ID,
    });
    const secondId = await submit(source.handle, {
      kind: "reparent-artifact",
      artifactId: OTHER_ID,
      parentId: CHILD_ID,
    });
    const dependentId = await submit(source.handle, {
      kind: "delete-artifact",
      artifactId: PARENT_ID,
    });
    source.fence();

    const evidence =
      source.handle.store.getState().poolReplacementWriteEvidence;
    const writes = source.handle.store.getState().writeCommands;
    const candidate = (commandId: string) => {
      const command = writes.find((entry) => entry.commandId === commandId);
      const proof = evidence?.find(
        (entry) => entry.command.commandId === commandId,
      );
      if (
        command === undefined ||
        proof === undefined ||
        proof.baseline === null
      ) {
        throw new Error(`Expected an adoption candidate for ${commandId}`);
      }
      return {
        command: {
          commandId: command.commandId,
          intent: command.intent,
          issuedAtMs: command.issuedAtMs,
          attempts: command.attempts,
          expectedEntityVersion: command.expectedEntityVersion,
        },
        baseline: proof.baseline,
        laneAuthority: null,
      };
    };
    const first = candidate(firstId);
    const second = candidate(secondId);
    const dependent = candidate(dependentId);
    expect(dependent.baseline.kind).toBe("dependent");
    if (dependent.baseline.kind !== "dependent") {
      throw new Error("Expected the Delete proof to depend on both Moves");
    }
    expect(dependent.baseline.predecessorIds).toEqual([firstId, secondId]);

    const valid = await validTarget.workerPort.call(
      "command/adopt-replacement",
      { phase: "prepare", commands: [first, second, dependent] },
      [],
    );
    expect(valid.accepted).toBe(true);
    const cancelled = await validTarget.workerPort.call(
      "command/adopt-replacement",
      { phase: "cancel" },
      [],
    );
    expect(cancelled.accepted).toBe(true);

    const missing = await missingTarget.workerPort.call(
      "command/adopt-replacement",
      { phase: "prepare", commands: [dependent] },
      [],
    );
    expect(missing.accepted).toBe(false);
    const reversed = await reverseTarget.workerPort.call(
      "command/adopt-replacement",
      { phase: "prepare", commands: [second, first, dependent] },
      [],
    );
    expect(reversed.accepted).toBe(false);
  } finally {
    source.handle.dispose();
    validTarget.handle.dispose();
    missingTarget.handle.dispose();
    reverseTarget.handle.dispose();
  }
});

it("does not name an earlier structural write whose effect the witness does not use", async () => {
  const firstReply = Promise.withResolvers<{ readonly hostId: string }>();
  const firstStarted = Promise.withResolvers<void>();
  const sent: SentWrite[] = [];
  let firstId = "";
  const artifactIds = [PARENT_ID, CHILD_ID, OTHER_ID, ALTERNATE_ID];
  const source = openFixture(
    "unrelated-source",
    artifactIds,
    undefined,
    undefined,
  );
  const successor = openFixture(
    "unrelated-successor",
    artifactIds,
    (commandId, intent) => {
      sent.push({ commandId, intent });
      if (commandId === firstId) {
        firstStarted.resolve();
        return firstReply.promise;
      }
      return Promise.resolve({ hostId: POOL_HOST_ID });
    },
    undefined,
  );
  const registry = __getOpenEpicRegistryForTests();
  registry.acquire(TASK_ID, () => source.handle);
  try {
    source.pause();
    firstId = await submit(source.handle, {
      kind: "reparent-artifact",
      artifactId: CHILD_ID,
      parentId: PARENT_ID,
    });
    const unrelatedId = await submit(source.handle, {
      kind: "reparent-artifact",
      artifactId: OTHER_ID,
      parentId: ALTERNATE_ID,
    });
    const dependentId = await submit(source.handle, {
      kind: "delete-artifact",
      artifactId: PARENT_ID,
    });
    const outcomes = Promise.allSettled([
      source.handle.store.getState().waitForWriteCommand(firstId),
      source.handle.store.getState().waitForWriteCommand(unrelatedId),
      source.handle.store.getState().waitForWriteCommand(dependentId),
    ]);
    source.fence();
    expect(
      source.handle.store
        .getState()
        .poolReplacementWriteEvidence?.find(
          ({ command }) => command.commandId === dependentId,
        ),
    ).toMatchObject({
      command: { commandId: dependentId },
      baseline: {
        kind: "dependent",
        witness: { kind: "delete-artifact" },
        predecessorIds: [firstId],
      },
    });
    swapPoolSession(source.handle, successor.handle);
    await firstStarted.promise;
    firstReply.resolve({ hostId: POOL_HOST_ID });
    const results = await outcomes;
    expect(results.every((result) => result.status === "fulfilled")).toBe(true);
    expect(sent.map((write) => write.commandId)).toEqual([
      firstId,
      unrelatedId,
      dependentId,
    ]);
  } finally {
    firstReply.resolve({ hostId: POOL_HOST_ID });
    source.handle.dispose();
    successor.handle.dispose();
  }
});

it("uses an unnamed earlier committed overlay only to veto a delete witness", async () => {
  const ids = [PARENT_ID, CHILD_ID, OTHER_ID];
  const initialParents = { [CHILD_ID]: PARENT_ID };
  const upstreamSends: SentWrite[] = [];
  const successorSends: SentWrite[] = [];
  const source = openFixture(
    "unnamed-overlay-source",
    ids,
    (commandId, intent) => {
      upstreamSends.push({ commandId, intent });
      return Promise.resolve({ hostId: POOL_HOST_ID });
    },
    initialParents,
  );
  const middle = openFixture(
    "unnamed-overlay-middle",
    ids,
    (commandId, intent) => {
      upstreamSends.push({ commandId, intent });
      return Promise.resolve({ hostId: POOL_HOST_ID });
    },
    initialParents,
  );
  const successor = openFixture(
    "unnamed-overlay-successor",
    ids,
    (commandId, intent) => {
      successorSends.push({ commandId, intent });
      return Promise.resolve({ hostId: POOL_HOST_ID });
    },
    initialParents,
  );
  const registry = __getOpenEpicRegistryForTests();
  registry.acquire(TASK_ID, () => source.handle);
  try {
    source.pause();
    const unnamedMoveId = await submit(source.handle, {
      kind: "reparent-artifact",
      artifactId: OTHER_ID,
      parentId: PARENT_ID,
    });
    middle.pause();
    source.fence();
    swapPoolSession(source.handle, middle.handle);
    await middle.handle.flush();
    expect(
      middle.handle.store.getState().artifacts.byId[OTHER_ID].parentId,
    ).toBeNull();

    const namedMoveId = await submit(middle.handle, {
      kind: "reparent-artifact",
      artifactId: CHILD_ID,
      parentId: null,
    });
    const deleteId = await submit(middle.handle, {
      kind: "delete-artifact",
      artifactId: PARENT_ID,
    });
    const outcomes = Promise.allSettled([
      source.handle.store.getState().waitForWriteCommand(unnamedMoveId),
      middle.handle.store.getState().waitForWriteCommand(namedMoveId),
      middle.handle.store.getState().waitForWriteCommand(deleteId),
    ]);
    middle.fence();
    const evidence =
      middle.handle.store.getState().poolReplacementWriteEvidence;
    expect(
      evidence?.find(({ command }) => command.commandId === unnamedMoveId),
    ).toMatchObject({
      command: { commandId: unnamedMoveId },
      dispatch: "not-sent",
    });
    expect(
      evidence?.find(({ command }) => command.commandId === namedMoveId),
    ).toMatchObject({
      command: { commandId: namedMoveId },
      dispatch: "not-sent",
    });
    expect(
      evidence?.find(({ command }) => command.commandId === deleteId),
    ).toMatchObject({
      command: { commandId: deleteId },
      baseline: {
        kind: "dependent",
        witness: { kind: "delete-artifact", descendants: [] },
        predecessorIds: [namedMoveId],
      },
    });
    swapPoolSession(middle.handle, successor.handle);

    const [unnamedMoveOutcome, namedMoveOutcome, deleteOutcome] =
      await outcomes;
    expect(unnamedMoveOutcome).toMatchObject({
      status: "fulfilled",
      value: { commandId: unnamedMoveId, state: "committed" },
    });
    expect(namedMoveOutcome).toMatchObject({
      status: "fulfilled",
      value: { commandId: namedMoveId, state: "committed" },
    });
    expect(deleteOutcome.status).toBe("rejected");
    const refusal: unknown =
      deleteOutcome.status === "rejected" ? deleteOutcome.reason : null;
    expect(refusal).toBeInstanceOf(PoolReplacementAbandonedWriteError);
    expect(successorSends).toEqual([
      {
        commandId: unnamedMoveId,
        intent: {
          kind: "reparent-artifact",
          artifactId: OTHER_ID,
          parentId: PARENT_ID,
        },
      },
      {
        commandId: namedMoveId,
        intent: {
          kind: "reparent-artifact",
          artifactId: CHILD_ID,
          parentId: null,
        },
      },
    ]);
    expect(successor.handle.store.getState().writeCommands).toContainEqual(
      expect.objectContaining({ commandId: deleteId, state: "abandoned" }),
    );
    expect(upstreamSends).toEqual([]);
  } finally {
    source.handle.dispose();
    middle.handle.dispose();
    successor.handle.dispose();
  }
});

it("replays the operator's Move C3 under P3 then Delete P3 after pool recovery", async () => {
  const sent: SentWrite[] = [];
  const source = openFixture(
    "operator-source",
    ["C3", "P3"],
    undefined,
    undefined,
  );
  const successor = openFixture(
    "operator-successor",
    ["C3", "P3"],
    (commandId, intent) => {
      sent.push({ commandId, intent });
      return Promise.resolve({ hostId: POOL_HOST_ID });
    },
    undefined,
  );
  const registry = __getOpenEpicRegistryForTests();
  registry.acquire(TASK_ID, () => source.handle);
  try {
    source.pause();
    const moveId = await submit(source.handle, {
      kind: "reparent-artifact",
      artifactId: "C3",
      parentId: "P3",
    });
    const deleteId = await submit(source.handle, {
      kind: "delete-artifact",
      artifactId: "P3",
    });
    const outcomes = Promise.all([
      source.handle.store.getState().waitForWriteCommand(moveId),
      source.handle.store.getState().waitForWriteCommand(deleteId),
    ]);
    source.fence();
    swapPoolSession(source.handle, successor.handle);

    const [moveOutcome, deleteOutcome] = await outcomes;
    expect(moveOutcome).toMatchObject({
      commandId: moveId,
      state: "committed",
    });
    expect(deleteOutcome).toMatchObject({
      commandId: deleteId,
      state: "committed",
    });
    expect(sent).toEqual([
      {
        commandId: moveId,
        intent: { kind: "reparent-artifact", artifactId: "C3", parentId: "P3" },
      },
      {
        commandId: deleteId,
        intent: { kind: "delete-artifact", artifactId: "P3" },
      },
    ]);
  } finally {
    source.handle.dispose();
    successor.handle.dispose();
  }
});

const terminalPredecessors: readonly {
  readonly name: string;
  readonly result: CommandSendFailure;
}[] = [
  {
    name: "definitive refusal",
    result: {
      kind: "rejected",
      resolution: {
        kind: "rejected",
        code: "FORBIDDEN",
        reason: "permission denied",
        retryable: false,
      },
    },
  },
  {
    name: "unknown outcome",
    result: { kind: "unknown-outcome", reason: "reply was lost" },
  },
];

it.each(terminalPredecessors)(
  "refuses the dependent after a predecessor has a $name",
  async ({ result }) => {
    const sent: SentWrite[] = [];
    const predecessorStarted = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<
      { readonly hostId: string } | CommandSendFailure
    >();
    let predecessorId = "";
    const source = openFixture(
      "terminal-source",
      [PARENT_ID, CHILD_ID],
      undefined,
      undefined,
    );
    const successor = openFixture(
      "terminal-successor",
      [PARENT_ID, CHILD_ID],
      (commandId, intent) => {
        sent.push({ commandId, intent });
        if (commandId !== predecessorId)
          return Promise.resolve({ hostId: POOL_HOST_ID });
        predecessorStarted.resolve();
        return reply.promise;
      },
      undefined,
    );
    const registry = __getOpenEpicRegistryForTests();
    registry.acquire(TASK_ID, () => source.handle);
    try {
      source.pause();
      predecessorId = await submit(source.handle, {
        kind: "reparent-artifact",
        artifactId: CHILD_ID,
        parentId: PARENT_ID,
      });
      const dependentId = await submit(source.handle, {
        kind: "delete-artifact",
        artifactId: PARENT_ID,
      });
      const dependentOutcome = source.handle.store
        .getState()
        .waitForWriteCommand(dependentId)
        .then(
          (value) => ({ status: "fulfilled" as const, value }),
          (reason: unknown) => ({ status: "rejected" as const, reason }),
        );
      source.fence();
      swapPoolSession(source.handle, successor.handle);
      await predecessorStarted.promise;
      reply.resolve(result);
      if (result.kind === "unknown-outcome") {
        await successor.handle.flush();
        const writes = successor.handle.store.getState().writeCommands;
        expect(
          writes.find((command) => command.commandId === predecessorId)
            ?.delivery,
        ).toBe("unknown-outcome");
        expect(
          writes.find((command) => command.commandId === dependentId)?.state,
        ).toBe("abandoned");
        const dependentResult = await dependentOutcome;
        expect(dependentResult.status).toBe("rejected");
        if (dependentResult.status === "rejected") {
          expect(dependentResult.reason).toBeInstanceOf(
            PoolReplacementAbandonedWriteError,
          );
        }
      } else {
        const predecessorOutcome = source.handle.store
          .getState()
          .waitForWriteCommand(predecessorId);
        const [predecessorResult, dependentResult] = await Promise.all([
          predecessorOutcome,
          dependentOutcome,
        ]);
        expect(predecessorResult).toMatchObject({
          commandId: predecessorId,
          state: "rejected",
        });
        expect(dependentResult.status).toBe("rejected");
        const refusal: unknown =
          dependentResult.status === "rejected" ? dependentResult.reason : null;
        expect(refusal).toBeInstanceOf(PoolReplacementAbandonedWriteError);
      }
      expect(sent).toEqual([
        {
          commandId: predecessorId,
          intent: {
            kind: "reparent-artifact",
            artifactId: CHILD_ID,
            parentId: PARENT_ID,
          },
        },
      ]);
      expect(successor.handle.store.getState().writeCommands).toContainEqual(
        expect.objectContaining({ commandId: dependentId, state: "abandoned" }),
      );
    } finally {
      reply.resolve(result);
      source.handle.dispose();
      successor.handle.dispose();
    }
  },
);

it("refuses the dependent when matching raw rows arrive but its predecessor refuses", async () => {
  const reply = Promise.withResolvers<
    { readonly hostId: string } | CommandSendFailure
  >();
  const started = Promise.withResolvers<void>();
  const sent: SentWrite[] = [];
  let predecessorId = "";
  const ids = [PARENT_ID, CHILD_ID];
  const source = openFixture(
    "matching-refusal-source",
    ids,
    undefined,
    undefined,
  );
  const successor = openFixture(
    "matching-refusal-successor",
    ids,
    (commandId, intent) => {
      sent.push({ commandId, intent });
      if (commandId !== predecessorId)
        return Promise.resolve({ hostId: POOL_HOST_ID });
      started.resolve();
      return reply.promise;
    },
    undefined,
  );
  const registry = __getOpenEpicRegistryForTests();
  registry.acquire(TASK_ID, () => source.handle);
  try {
    source.pause();
    predecessorId = await submit(source.handle, {
      kind: "reparent-artifact",
      artifactId: CHILD_ID,
      parentId: PARENT_ID,
    });
    const dependentId = await submit(source.handle, {
      kind: "delete-artifact",
      artifactId: PARENT_ID,
    });
    const predecessorOutcome = source.handle.store
      .getState()
      .waitForWriteCommand(predecessorId);
    const dependentOutcome = source.handle.store
      .getState()
      .waitForWriteCommand(dependentId);
    source.fence();
    swapPoolSession(source.handle, successor.handle);
    await started.promise;
    successor.sendDelta({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: "matching-refusal-successor",
      seq: 2,
      artifactUpserts: [
        {
          id: CHILD_ID,
          kind: "spec",
          folderName: CHILD_ID,
          title: "Original artifact title",
          createdAt: 10,
          updatedAt: 12,
          createdManually: true,
          parentId: PARENT_ID,
          revision: 2,
        },
      ],
      artifactTombstones: [],
      commentThreadUpserts: [],
      commentThreadRemovals: [],
      epicMeta: null,
    });
    reply.resolve({
      kind: "rejected",
      resolution: {
        kind: "rejected",
        code: "FORBIDDEN",
        reason: "permission denied",
        retryable: false,
      },
    });
    const [predecessorResult, dependentResult] = await Promise.all([
      predecessorOutcome,
      dependentOutcome.then(
        (value) => ({ status: "fulfilled" as const, value }),
        (reason: unknown) => ({ status: "rejected" as const, reason }),
      ),
    ]);
    expect(predecessorResult).toMatchObject({
      commandId: predecessorId,
      state: "rejected",
    });
    expect(dependentResult.status).toBe("rejected");
    const refusal: unknown =
      dependentResult.status === "rejected" ? dependentResult.reason : null;
    expect(refusal).toBeInstanceOf(PoolReplacementAbandonedWriteError);
    expect(sent).toEqual([
      {
        commandId: predecessorId,
        intent: {
          kind: "reparent-artifact",
          artifactId: CHILD_ID,
          parentId: PARENT_ID,
        },
      },
    ]);
  } finally {
    reply.resolve({
      kind: "rejected",
      resolution: {
        kind: "rejected",
        code: "FORBIDDEN",
        reason: "permission denied",
        retryable: false,
      },
    });
    source.handle.dispose();
    successor.handle.dispose();
  }
});

const rawPeerDescendantSchedules: readonly {
  readonly name: string;
  readonly initialParents: Readonly<Record<string, string | null>> | undefined;
  readonly predecessor: EpicWriteCommandIntent;
  readonly peerParentId: string;
}[] = [
  {
    name: "a new child under the delete target",
    initialParents: undefined,
    predecessor: {
      kind: "reparent-artifact",
      artifactId: CHILD_ID,
      parentId: PARENT_ID,
    },
    peerParentId: PARENT_ID,
  },
  {
    name: "a new child under a named deleted descendant",
    initialParents: { [CHILD_ID]: PARENT_ID },
    predecessor: { kind: "delete-artifact", artifactId: CHILD_ID },
    peerParentId: CHILD_ID,
  },
];

it.each(rawPeerDescendantSchedules)(
  "refuses a delete after raw peer records add $name",
  async ({ initialParents, predecessor, peerParentId }) => {
    const reply = Promise.withResolvers<{ readonly hostId: string }>();
    const started = Promise.withResolvers<void>();
    const sent: SentWrite[] = [];
    let predecessorId = "";
    const ids = [PARENT_ID, CHILD_ID, OTHER_ID];
    const source = openFixture("peer-source", ids, undefined, initialParents);
    const successor = openFixture(
      "peer-successor",
      ids,
      (commandId, intent) => {
        sent.push({ commandId, intent });
        if (commandId !== predecessorId)
          return Promise.resolve({ hostId: POOL_HOST_ID });
        started.resolve();
        return reply.promise;
      },
      initialParents,
    );
    const registry = __getOpenEpicRegistryForTests();
    registry.acquire(TASK_ID, () => source.handle);
    try {
      source.pause();
      predecessorId = await submit(source.handle, predecessor);
      const dependentId = await submit(source.handle, {
        kind: "delete-artifact",
        artifactId: PARENT_ID,
      });
      const outcomes = Promise.allSettled([
        source.handle.store.getState().waitForWriteCommand(predecessorId),
        source.handle.store.getState().waitForWriteCommand(dependentId),
      ]);
      source.fence();
      swapPoolSession(source.handle, successor.handle);
      await started.promise;
      successor.sendDelta({
        kind: "delta",
        hasBinaryPayload: false,
        authorityEpoch: "peer-successor",
        seq: 2,
        artifactUpserts: [
          {
            id: OTHER_ID,
            kind: "spec",
            folderName: OTHER_ID,
            title: "Original artifact title",
            createdAt: 10,
            updatedAt: 12,
            createdManually: true,
            parentId: peerParentId,
            revision: 2,
          },
        ],
        artifactTombstones: [],
        commentThreadUpserts: [],
        commentThreadRemovals: [],
        epicMeta: null,
      });
      reply.resolve({ hostId: POOL_HOST_ID });
      const [predecessorOutcome, dependentOutcome] = await outcomes;
      expect(predecessorOutcome.status).toBe("fulfilled");
      expect(dependentOutcome.status).toBe("rejected");
      expect(sent.map((write) => write.commandId)).toEqual([predecessorId]);
      expect(successor.handle.store.getState().writeCommands).toContainEqual(
        expect.objectContaining({ commandId: dependentId, state: "abandoned" }),
      );
    } finally {
      reply.resolve({ hostId: POOL_HOST_ID });
      source.handle.dispose();
      successor.handle.dispose();
    }
  },
);

const retryWitnessScenarios: readonly {
  readonly name: string;
  readonly intents: readonly EpicWriteCommandIntent[];
}[] = [
  {
    name: "independent Delete",
    intents: [{ kind: "delete-artifact", artifactId: PARENT_ID }],
  },
  {
    name: "dependent Move then Delete",
    intents: [
      {
        kind: "reparent-artifact",
        artifactId: CHILD_ID,
        parentId: PARENT_ID,
      },
      { kind: "delete-artifact", artifactId: PARENT_ID },
    ],
  },
];

it.each(retryWitnessScenarios)(
  "abandons a $name on manual retry after a peer adds a child",
  async ({ intents }) => {
    const artifactIds = [PARENT_ID, CHILD_ID, OTHER_ID];
    const sent: SentWrite[] = [];
    const firstRefusal = Promise.withResolvers<void>();
    const attemptsById = new Map<string, number>();
    let retryId = "";
    const source = openFixture(
      "retry-witness-source",
      artifactIds,
      undefined,
      undefined,
    );
    const successor = openFixture(
      "retry-witness-successor",
      artifactIds,
      (commandId, intent) => {
        sent.push({ commandId, intent });
        const attempts = (attemptsById.get(commandId) ?? 0) + 1;
        attemptsById.set(commandId, attempts);
        if (commandId === retryId && attempts === 1) {
          firstRefusal.resolve();
          return Promise.resolve(MANUAL_RETRY_FAILURE);
        }
        return Promise.resolve({ hostId: POOL_HOST_ID });
      },
      undefined,
    );
    const registry = __getOpenEpicRegistryForTests();
    registry.acquire(TASK_ID, () => source.handle);
    try {
      source.pause();
      const commandIds: string[] = [];
      for (const intent of intents) {
        commandIds.push(await submit(source.handle, intent));
      }
      retryId = commandIds[commandIds.length - 1] ?? "";
      if (retryId.length === 0) throw new Error("Expected a Delete command");
      const originalOutcome = source.handle.store
        .getState()
        .waitForWriteCommand(retryId)
        .then(
          (value) => ({ status: "fulfilled" as const, value }),
          (reason: unknown) => ({ status: "rejected" as const, reason }),
        );
      source.fence();
      swapPoolSession(source.handle, successor.handle);
      await firstRefusal.promise;
      await successor.handle.flush();

      const firstAttempt = successor.handle.store
        .getState()
        .writeCommands.find((command) => command.commandId === retryId);
      expect(firstAttempt).toMatchObject({
        commandId: retryId,
        state: "pending",
        delivery: "queued",
      });
      expect(attemptsById.get(retryId)).toBe(1);
      successor.sendDelta({
        kind: "delta",
        hasBinaryPayload: false,
        authorityEpoch: "retry-witness-successor",
        seq: 2,
        artifactUpserts: [
          {
            id: OTHER_ID,
            kind: "spec",
            folderName: OTHER_ID,
            title: "Original artifact title",
            createdAt: 10,
            updatedAt: 12,
            createdManually: true,
            parentId: PARENT_ID,
            revision: 2,
          },
        ],
        artifactTombstones: [],
        commentThreadUpserts: [],
        commentThreadRemovals: [],
        epicMeta: null,
      });
      successor.handle.store.getState().retryWriteCommand(retryId);
      const settled = await originalOutcome;
      expect(settled.status).toBe("rejected");
      if (settled.status === "rejected") {
        expect(settled.reason).toBeInstanceOf(
          PoolReplacementAbandonedWriteError,
        );
      }
      expect(attemptsById.get(retryId)).toBe(1);
      expect(sent.map((write) => write.commandId)).toEqual(commandIds);
      expect(successor.handle.store.getState().writeCommands).toContainEqual(
        expect.objectContaining({ commandId: retryId, state: "abandoned" }),
      );
    } finally {
      source.handle.dispose();
      successor.handle.dispose();
    }
  },
);

it("retries a carried Delete on the same successor after an unrelated Move lands", async () => {
  const sent: SentWrite[] = [];
  const firstRefusal = Promise.withResolvers<void>();
  const attemptsById = new Map<string, number>();
  let deleteId = "";
  const artifactIds = [PARENT_ID, CHILD_ID, OTHER_ID, ALTERNATE_ID];
  const source = openFixture(
    "retry-control-source",
    artifactIds,
    undefined,
    undefined,
  );
  const successor = openFixture(
    "retry-control-successor",
    artifactIds,
    (commandId, intent) => {
      sent.push({ commandId, intent });
      const attempts = (attemptsById.get(commandId) ?? 0) + 1;
      attemptsById.set(commandId, attempts);
      if (intent.kind === "delete-artifact" && attempts === 1) {
        firstRefusal.resolve();
        return Promise.resolve(MANUAL_RETRY_FAILURE);
      }
      return Promise.resolve({ hostId: POOL_HOST_ID });
    },
    undefined,
  );
  const registry = __getOpenEpicRegistryForTests();
  registry.acquire(TASK_ID, () => source.handle);
  try {
    source.pause();
    const moveId = await submit(source.handle, {
      kind: "reparent-artifact",
      artifactId: OTHER_ID,
      parentId: ALTERNATE_ID,
    });
    deleteId = await submit(source.handle, {
      kind: "delete-artifact",
      artifactId: PARENT_ID,
    });
    const outcomes = Promise.all([
      source.handle.store.getState().waitForWriteCommand(moveId),
      source.handle.store.getState().waitForWriteCommand(deleteId),
    ]);
    source.fence();
    swapPoolSession(source.handle, successor.handle);
    await firstRefusal.promise;
    await successor.handle.flush();

    const firstAttempt = successor.handle.store
      .getState()
      .writeCommands.find((command) => command.commandId === deleteId);
    expect(firstAttempt).toMatchObject({
      commandId: deleteId,
      state: "pending",
      delivery: "queued",
    });
    expect(
      successor.handle.store.getState().artifacts.byId[PARENT_ID],
    ).toBeDefined();
    expect(attemptsById.get(deleteId)).toBe(1);
    expect(
      successor.handle.store
        .getState()
        .writeCommands.find((command) => command.commandId === moveId)?.state,
    ).toBe("committed");

    successor.handle.store.getState().retryWriteCommand(deleteId);
    const [moveResult, deleteResult] = await outcomes;
    expect(moveResult).toMatchObject({ commandId: moveId, state: "committed" });
    expect(deleteResult).toMatchObject({
      commandId: deleteId,
      state: "committed",
    });
    expect(attemptsById.get(deleteId)).toBe(2);
    expect(sent).toEqual([
      {
        commandId: moveId,
        intent: {
          kind: "reparent-artifact",
          artifactId: OTHER_ID,
          parentId: ALTERNATE_ID,
        },
      },
      {
        commandId: deleteId,
        intent: { kind: "delete-artifact", artifactId: PARENT_ID },
      },
      {
        commandId: deleteId,
        intent: { kind: "delete-artifact", artifactId: PARENT_ID },
      },
    ]);
  } finally {
    source.handle.dispose();
    successor.handle.dispose();
  }
});

it("keeps the delete witness confirmed before the worker sees a newer subtree", async () => {
  const sent: SentWrite[] = [];
  const artifactIds = [PARENT_ID, CHILD_ID];
  const initialParents = { [CHILD_ID]: PARENT_ID };
  const source = openFixture(
    "confirmed-witness-source",
    artifactIds,
    undefined,
    initialParents,
  );
  const successor = openFixture(
    "confirmed-witness-successor",
    artifactIds,
    (commandId, intent) => {
      sent.push({ commandId, intent });
      return Promise.resolve({ hostId: POOL_HOST_ID });
    },
    initialParents,
  );
  const registry = __getOpenEpicRegistryForTests();
  registry.acquire(TASK_ID, () => source.handle);
  try {
    source.pause();
    const confirmedWitness: DeleteAdoptionWitness = {
      kind: "delete-artifact",
      taskId: TASK_ID,
      artifact: { id: PARENT_ID, kind: "spec", createdAt: 10 },
      parentId: null,
      descendants: [],
    };
    const deleteId = await submit(source.handle, {
      kind: "delete-artifact",
      artifactId: PARENT_ID,
      confirmedWitness,
    });
    const outcome = source.handle.store
      .getState()
      .waitForWriteCommand(deleteId);
    source.fence();
    expect(
      source.handle.store.getState().poolReplacementWriteEvidence,
    ).toMatchObject([
      {
        command: { commandId: deleteId },
        dispatch: "not-sent",
        baseline: null,
        ended: null,
      },
    ]);
    swapPoolSession(source.handle, successor.handle);
    const settled = await outcome.then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    );
    expect(settled.status).toBe("rejected");
    const refusal: unknown =
      settled.status === "rejected" ? settled.reason : null;
    expect(refusal).toBeInstanceOf(PoolReplacementAbandonedWriteError);
    expect(sent).toEqual([]);
  } finally {
    source.handle.dispose();
    successor.handle.dispose();
  }
});

it("fails closed when a standalone optimistic move changes the delete display", async () => {
  const artifactIds = [PARENT_ID, CHILD_ID, OTHER_ID];
  const sent: SentWrite[] = [];
  const source = openFixture(
    "unexplained-display-source",
    artifactIds,
    undefined,
    undefined,
  );
  const successor = openFixture(
    "unexplained-display-successor",
    artifactIds,
    (commandId, intent) => {
      sent.push({ commandId, intent });
      return Promise.resolve({ hostId: POOL_HOST_ID });
    },
    undefined,
  );
  const registry = __getOpenEpicRegistryForTests();
  registry.acquire(TASK_ID, () => source.handle);
  try {
    source.pause();
    const queuedMoveId = await submit(source.handle, {
      kind: "reparent-artifact",
      artifactId: CHILD_ID,
      parentId: PARENT_ID,
    });
    const standaloneMoveId = await source.handle.store
      .getState()
      .beginReparentMutation(OTHER_ID, PARENT_ID);
    expect(standaloneMoveId).not.toBeNull();
    expect(
      source.handle.store.getState().tree.nodeById[OTHER_ID].parentId,
    ).toBe(PARENT_ID);

    const deleteId = await submit(source.handle, {
      kind: "delete-artifact",
      artifactId: PARENT_ID,
    });
    const outcomes = Promise.allSettled([
      source.handle.store.getState().waitForWriteCommand(queuedMoveId),
      source.handle.store.getState().waitForWriteCommand(deleteId),
    ]);
    source.fence();
    const evidence =
      source.handle.store.getState().poolReplacementWriteEvidence;
    expect(evidence).toHaveLength(2);
    expect(evidence?.[0]).toMatchObject({
      command: { commandId: queuedMoveId },
      baseline: { kind: "reparent-artifact" },
    });
    expect(evidence?.[1]).toMatchObject({
      command: { commandId: deleteId },
      dispatch: "not-sent",
      baseline: null,
      ended: null,
    });
    swapPoolSession(source.handle, successor.handle);
    const [moveOutcome, deleteOutcome] = await outcomes;
    expect(moveOutcome).toMatchObject({
      status: "fulfilled",
      value: { commandId: queuedMoveId },
    });
    expect(deleteOutcome.status).toBe("rejected");
    expect(sent.map(({ commandId }) => commandId)).toEqual([queuedMoveId]);
  } finally {
    source.handle.dispose();
    successor.handle.dispose();
  }
});

it("refuses a dependent after a second pool replacement before its predecessor replies", async () => {
  const pendingReply = Promise.withResolvers<{ readonly hostId: string }>();
  const predecessorStarted = Promise.withResolvers<void>();
  const secondSuccessorSends: SentWrite[] = [];
  let predecessorId = "";
  const artifactIds = [PARENT_ID, CHILD_ID, OTHER_ID];
  const source = openFixture("twice-source", artifactIds, undefined, undefined);
  const firstSuccessor = openFixture(
    "twice-first-successor",
    artifactIds,
    (commandId) => {
      if (commandId === predecessorId) {
        predecessorStarted.resolve();
        return pendingReply.promise;
      }
      return Promise.resolve({ hostId: POOL_HOST_ID });
    },
    undefined,
  );
  const secondSuccessor = openFixture(
    "twice-second-successor",
    artifactIds,
    (commandId, intent) => {
      secondSuccessorSends.push({ commandId, intent });
      return Promise.resolve({ hostId: POOL_HOST_ID });
    },
    undefined,
  );
  const registry = __getOpenEpicRegistryForTests();
  registry.acquire(TASK_ID, () => source.handle);
  try {
    source.pause();
    predecessorId = await submit(source.handle, {
      kind: "reparent-artifact",
      artifactId: CHILD_ID,
      parentId: PARENT_ID,
    });
    const dependentId = await submit(source.handle, {
      kind: "delete-artifact",
      artifactId: PARENT_ID,
    });
    const dependentOutcome = source.handle.store
      .getState()
      .waitForWriteCommand(dependentId);
    source.fence();
    swapPoolSession(source.handle, firstSuccessor.handle);
    await predecessorStarted.promise;
    const unrelatedId = await submit(firstSuccessor.handle, {
      kind: "rename-artifact",
      artifactId: OTHER_ID,
      title: "Rename carried through the second replacement",
    });
    const unrelatedOutcome = firstSuccessor.handle.store
      .getState()
      .waitForWriteCommand(unrelatedId);

    firstSuccessor.fence();
    swapPoolSession(firstSuccessor.handle, secondSuccessor.handle);
    const result = await dependentOutcome.then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    );
    expect(result.status).toBe("rejected");
    const refusal: unknown =
      result.status === "rejected" ? result.reason : null;
    expect(refusal).toBeInstanceOf(PoolReplacementAbandonedWriteError);
    const unrelatedResult = await unrelatedOutcome;
    expect(unrelatedResult).toMatchObject({
      commandId: unrelatedId,
      state: "committed",
    });
    expect(secondSuccessorSends).toEqual([
      {
        commandId: unrelatedId,
        intent: {
          kind: "rename-artifact",
          artifactId: OTHER_ID,
          title: "Rename carried through the second replacement",
        },
      },
    ]);
  } finally {
    pendingReply.resolve({ hostId: POOL_HOST_ID });
    source.handle.dispose();
    firstSuccessor.handle.dispose();
    secondSuccessor.handle.dispose();
  }
});

it("refuses a delete when an authoritative coalesced delta moves X back under its parent", async () => {
  const reply = Promise.withResolvers<{ readonly hostId: string }>();
  const started = Promise.withResolvers<void>();
  const sent: string[] = [];
  let predecessorId = "";
  const artifactIds = [PARENT_ID, CHILD_ID];
  const initialParents = { [CHILD_ID]: PARENT_ID };
  const source = openFixture(
    "move-back-source",
    artifactIds,
    undefined,
    initialParents,
  );
  const successor = openFixture(
    "move-back-successor",
    artifactIds,
    (commandId) => {
      sent.push(commandId);
      if (commandId !== predecessorId)
        return Promise.resolve({ hostId: POOL_HOST_ID });
      started.resolve();
      return reply.promise;
    },
    initialParents,
  );
  const registry = __getOpenEpicRegistryForTests();
  registry.acquire(TASK_ID, () => source.handle);
  try {
    source.pause();
    predecessorId = await submit(source.handle, {
      kind: "reparent-artifact",
      artifactId: CHILD_ID,
      parentId: null,
    });
    const dependentId = await submit(source.handle, {
      kind: "delete-artifact",
      artifactId: PARENT_ID,
    });
    const outcomes = Promise.allSettled([
      source.handle.store.getState().waitForWriteCommand(predecessorId),
      source.handle.store.getState().waitForWriteCommand(dependentId),
    ]);
    source.fence();
    swapPoolSession(source.handle, successor.handle);
    await started.promise;
    successor.sendDelta({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: "move-back-successor",
      seq: 2,
      artifactUpserts: [
        {
          id: CHILD_ID,
          kind: "spec",
          folderName: CHILD_ID,
          title: "Original artifact title",
          createdAt: 10,
          updatedAt: 13,
          createdManually: true,
          parentId: PARENT_ID,
          revision: 3,
        },
      ],
      artifactTombstones: [],
      commentThreadUpserts: [],
      commentThreadRemovals: [],
      epicMeta: null,
    });
    reply.resolve({ hostId: POOL_HOST_ID });
    const [predecessorOutcome, dependentOutcome] = await outcomes;
    expect(predecessorOutcome.status).toBe("fulfilled");
    expect(dependentOutcome.status).toBe("rejected");
    expect(sent).toEqual([predecessorId]);
    expect(successor.handle.store.getState().writeCommands).toContainEqual(
      expect.objectContaining({ commandId: dependentId, state: "abandoned" }),
    );
  } finally {
    reply.resolve({ hostId: POOL_HOST_ID });
    source.handle.dispose();
    successor.handle.dispose();
  }
});
