import { expect, it, vi } from "vitest";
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
  onlyInAccountA,
  rowIds,
  savedCloudCopy,
} from "./cloud-copy-sweep.fixture";

it("removes account A's cloud copy once account B's listing omits it, and brings it back for A", async () => {
  const { window } = await savedCloudCopy();

  await changeAccount(window, incoming);
  await vi.waitFor(() => expect(rowIds(window)).toEqual([]));

  await changeAccount(window, previous);
  await vi.waitFor(() => expect(rowIds(window)).toEqual([probeCloudDraftId]));
});

it("removes a saved cloud copy from a launch under account B, and brings it back for A", async () => {
  const { persisted } = await savedCloudCopy();
  const launched = await openWindow(
    incoming,
    persisted,
    noHostDrafts,
    acknowledgedProjection,
  );
  expect(rowIds(launched)).toEqual([probeCloudDraftId]);

  await mountCloud(launched, onlyInAccountA([probeCloudSummary]));
  await vi.waitFor(() => expect(rowIds(launched)).toEqual([]));

  await changeAccount(launched, previous);
  await vi.waitFor(() => expect(rowIds(launched)).toEqual([probeCloudDraftId]));
});

it("removes a saved cloud copy that the same account's cloud stopped listing before a launch", async () => {
  const { persisted } = await savedCloudCopy();
  const launched = await openWindow(
    previous,
    persisted,
    noHostDrafts,
    acknowledgedProjection,
  );
  expect(rowIds(launched)).toEqual([probeCloudDraftId]);

  await mountCloud(launched, emptyCloud);

  await vi.waitFor(() => expect(rowIds(launched)).toEqual([]));
});
