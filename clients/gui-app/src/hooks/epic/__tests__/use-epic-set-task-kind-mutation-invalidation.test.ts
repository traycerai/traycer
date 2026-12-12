import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import type { GetTaskContextsResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { invalidateTaskListsAfterKindChange } from "@/hooks/epic/use-epic-set-task-kind-mutation";
import { createAppQueryClient } from "@/lib/query-client";
import {
  heldRead,
  recordPublications,
} from "@/lib/test-support/held-query-reads";
import { openTaskContextReadKey } from "@/lib/query-keys/host-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * A task's kind decides where it is listed, so the write invalidates the
 * person's lists and every read of that one task. A first read of the task that
 * is still out when the kind changes was asked about the old kind: it is
 * replaced by a new request, and what it brings back is never published.
 */

const USER_ID = "user-kind";
const TASK_ID = "task-kind";
const HOST_A = "host-a";
const HOST_B = "host-b";
const PROFILE = { userId: USER_ID, userName: "U", email: "u@example.com" };
const CONTEXT = { userId: USER_ID, username: "U" };

describe("a kind change while a task's first read is out", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = createAppQueryClient();
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
  });

  afterEach(() => {
    useAuthStore.getState().setSignedOut();
    queryClient.clear();
  });

  /** An answer told apart from another by the id it names. */
  function answerNaming(marker: string): GetTaskContextsResponse {
    return { tasks: { [marker]: { status: "confirmed-absent" } } };
  }

  it("replaces the read on every host of the account with a new request, and publishes only what the new request answers", async () => {
    const recorder = recordPublications(queryClient);
    const keys = {
      hostA: openTaskContextReadKey(HOST_A, USER_ID, TASK_ID),
      hostB: openTaskContextReadKey(HOST_B, USER_ID, TASK_ID),
      otherTask: openTaskContextReadKey(HOST_A, USER_ID, "task-other"),
      otherAccount: openTaskContextReadKey(HOST_A, "user-other", TASK_ID),
    };
    const reads = {
      hostA: heldRead<GetTaskContextsResponse>(queryClient, keys.hostA),
      hostB: heldRead<GetTaskContextsResponse>(queryClient, keys.hostB),
      otherTask: heldRead<GetTaskContextsResponse>(queryClient, keys.otherTask),
      otherAccount: heldRead<GetTaskContextsResponse>(
        queryClient,
        keys.otherAccount,
      ),
    };
    await Promise.all(Object.values(reads).map((read) => read.sent(1)));

    invalidateTaskListsAfterKindChange(queryClient, TASK_ID);
    await reads.hostA.sent(2);
    await reads.hostB.sent(2);
    // Another task's read and another account's read were not part of it.
    expect(reads.otherTask.asked).toHaveLength(1);
    expect(reads.otherAccount.asked).toHaveLength(1);

    // The replaced requests answer late; the new ones answer; the reads the
    // change did not concern answer last, so their publication is the barrier.
    reads.hostA.asked[0]?.(answerNaming("before-the-change"));
    reads.hostB.asked[0]?.(answerNaming("before-the-change"));
    reads.hostA.asked[1]?.(answerNaming("after-the-change"));
    reads.hostB.asked[1]?.(answerNaming("after-the-change"));
    reads.otherTask.asked[0]?.(answerNaming("other-task"));
    reads.otherAccount.asked[0]?.(answerNaming("other-account"));
    await recorder.published(keys.otherTask, 1);
    await recorder.published(keys.otherAccount, 1);
    await recorder.published(keys.hostA, 1);
    await recorder.published(keys.hostB, 1);
    recorder.unsubscribe();

    const named = (key: readonly unknown[]): string[] =>
      recorder
        .dataFor<GetTaskContextsResponse>(key)
        .map((answer) => Object.keys(answer.tasks).join(","));
    expect(named(keys.hostA)).toEqual(["after-the-change"]);
    expect(named(keys.hostB)).toEqual(["after-the-change"]);
    expect(named(keys.otherTask)).toEqual(["other-task"]);
    expect(named(keys.otherAccount)).toEqual(["other-account"]);
    for (const read of Object.values(reads)) read.stop();
  });

  it("asks nothing when nobody is signed in", async () => {
    useAuthStore.getState().setSignedOut();
    const read = heldRead<GetTaskContextsResponse>(
      queryClient,
      openTaskContextReadKey(HOST_A, USER_ID, TASK_ID),
    );
    await read.sent(1);

    invalidateTaskListsAfterKindChange(queryClient, TASK_ID);

    expect(queryClient.isFetching()).toBe(1);
    expect(read.asked).toHaveLength(1);
    read.stop();
  });
});
