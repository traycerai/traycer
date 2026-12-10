import { expect, it, vi } from "vitest";
import {
  content,
  incoming,
  probeCloudDraftId,
  probeCloudHead,
} from "./draft-mirror-account-switch.fixture";
import {
  changeAccount,
  deliverHostCopy,
  ownerCopy,
  rowIds,
  savedCloudCopy,
  storeRow,
} from "./cloud-copy-sweep.fixture";

it("clears the cloud-copy mark when a computer's copy with different text replaces the row", async () => {
  const { window, savedRows } = await savedCloudCopy();

  await deliverHostCopy(
    window,
    ownerCopy(probeCloudDraftId, 3, content("newer on the computer")),
  );
  await vi.waitFor(async () =>
    expect((await storeRow(probeCloudDraftId))?.hostRevision).toBe(3),
  );

  expect((await savedRows()).landingDrafts[0]).not.toHaveProperty("cloudCopy");
});

it("keeps the cloud-copy mark through a computer's copy with equal text, so a later listing that omits it removes the row", async () => {
  const { window, savedRows } = await savedCloudCopy();
  await deliverHostCopy(
    window,
    ownerCopy(probeCloudDraftId, 3, probeCloudHead.portable.content),
  );
  await vi.waitFor(async () =>
    expect((await storeRow(probeCloudDraftId))?.hostRevision).toBe(3),
  );
  expect((await savedRows()).landingDrafts[0]?.cloudCopy).toBe(true);

  await changeAccount(window, incoming);

  await vi.waitFor(() => expect(rowIds(window)).toEqual([]));
});
