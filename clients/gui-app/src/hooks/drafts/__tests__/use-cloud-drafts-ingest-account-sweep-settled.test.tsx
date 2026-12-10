import { act } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ListCloudChatsResponse } from "@traycer/protocol/host/epic/cloud-chat";
import {
  acknowledgedProjection,
  incoming,
  openWindow,
  previous,
  probeCloudDraftId,
  probeCloudSummary,
} from "./draft-mirror-account-switch.fixture";
import {
  changeAccount,
  emptyCloud,
  mountCloud,
  noHostDrafts,
  rowIds,
  savedCloudCopy,
} from "./cloud-copy-sweep.fixture";

it("removes nothing on a listing that failed after earlier data, only on the next one that succeeds", async () => {
  const { persisted } = await savedCloudCopy();
  const launched = await openWindow(
    previous,
    persisted,
    noHostDrafts,
    acknowledgedProjection,
  );
  // Listed with no published head, so the earlier data leaves the rebuilt row
  // exactly as the launch made it.
  const cloud = await mountCloud(launched, () => ({
    chats: [{ ...probeCloudSummary, headSha256: null }],
  }));
  await vi.waitFor(() => expect(cloud.directory().settled).toBe(true));
  const refetch = () =>
    act(async () => {
      await cloud.queryClient.refetchQueries();
      await vi.advanceTimersByTimeAsync(0);
    });

  launched.serveCloudListing(() => {
    throw new Error("listing unavailable");
  });
  await refetch();
  expect(cloud.directory().visible).toBe(false);
  expect(rowIds(launched)).toEqual([probeCloudDraftId]);

  launched.serveCloudListing(emptyCloud);
  await refetch();
  expect(rowIds(launched)).toEqual([]);
});

it("removes nothing on account A's listing answered after a change to B, and leaves the decision to B's own", async () => {
  const { persisted } = await savedCloudCopy();
  const launched = await openWindow(
    previous,
    persisted,
    noHostDrafts,
    acknowledgedProjection,
  );
  const answers = {
    [previous]: Promise.withResolvers<ListCloudChatsResponse>(),
    [incoming]: Promise.withResolvers<ListCloudChatsResponse>(),
  };
  const asked: Array<string | null> = [];
  const cloud = await mountCloud(launched, (viewer) => {
    asked.push(viewer);
    return answers[viewer === previous ? previous : incoming].promise;
  });
  await vi.waitFor(() => expect(asked).toEqual([previous]));

  await changeAccount(launched, incoming);
  await vi.waitFor(() => expect(asked).toEqual([previous, incoming]));
  await act(async () => {
    answers[previous].resolve({ chats: [] });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(rowIds(launched)).toEqual([probeCloudDraftId]);
  // A's request was cancelled: no cached listing took its answer.
  expect(
    cloud.queryClient
      .getQueryCache()
      .getAll()
      .filter(({ state }) => state.data !== undefined),
  ).toEqual([]);

  answers[incoming].resolve({ chats: [] });
  await vi.waitFor(() => expect(rowIds(launched)).toEqual([]));
});
