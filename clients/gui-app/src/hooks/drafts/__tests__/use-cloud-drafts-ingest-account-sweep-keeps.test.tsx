import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  content,
  host,
  incoming,
  openWindow,
  previous,
  probeCloudDraftId,
  probeCloudHead,
  probeCloudSummary,
  replicaOwner,
} from "./draft-mirror-account-switch.fixture";
import {
  changeAccount,
  controlCopyId,
  controlSummary,
  emptyCloud,
  mountCloud,
  ownerCopy,
  rowIds,
  saveCloudCopies,
  storeRow,
  type DesktopWindow,
} from "./cloud-copy-sweep.fixture";

const cloudText = probeCloudHead.portable;

/** Mounts a mirror on a second computer and places drafts on it. */
async function connectOtherComputer(window: DesktopWindow) {
  const { useDraftMirrorForHost } =
    await import("@/hooks/drafts/use-draft-mirror-for-host");
  window.answerUpsertsAs(replicaOwner);
  window.oldWrite.resolve();
  window.bindAdoptionHost(replicaOwner);
  const mirror = renderHook(() => useDraftMirrorForHost(replicaOwner));
  await vi.waitFor(() => expect(window.transport.sessions).toHaveLength(2));
  return () => {
    window.bindAdoptionHost(host.hostId);
    mirror.unmount();
  };
}

async function untilSynced(id: string) {
  await vi.waitFor(async () => {
    const row = await storeRow(id);
    expect(row?.hostRevision).toBe(90);
    expect(row?.syncedGeneration).toBe(row?.generation);
  });
}

it("keeps a draft typed, saved and published here when another account's listing omits it", async () => {
  const { window, savedRows } = await saveCloudCopies([controlSummary]);
  const disconnect = await connectOtherComputer(window);
  const { useLandingDraftStore } =
    await import("@/stores/home/landing-draft-store");
  const id = "typed-here";
  useLandingDraftStore.getState().createDraftWithId(id, null);
  useLandingDraftStore.getState().setDraftContent(id, content("typed"), null);
  await window.flushMirror();
  await untilSynced(id);
  window.transport.sessions[1]?.emit(
    {
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 2,
      draftId: id,
      revision: 91,
      draft: {
        ...ownerCopy(id, 91, content("typed")),
        publication: {
          status: "current",
          lastPublishedAt: 1,
          publishedRevision: 91,
          halted: null,
        },
      },
    },
    null,
  );
  await vi.waitFor(async () =>
    expect((await storeRow(id))?.publication?.status).toBe("current"),
  );
  expect(
    (await savedRows()).landingDrafts.find((row) => row.id === id),
  ).not.toHaveProperty("cloudCopy");
  disconnect();

  await changeAccount(window, incoming);

  // The cloud copy beside it leaving shows that B's listing has swept.
  await vi.waitFor(() => expect(rowIds(window)).not.toContain(controlCopyId));
  expect(rowIds(window)).toEqual([id]);
});

it.each([{ edit: "text" }, { edit: "folder" }])(
  "keeps a cloud copy whose $edit was edited here, after that edit is saved and the account changes",
  async ({ edit }) => {
    const { file, persisted } = await saveCloudCopies([
      probeCloudSummary,
      controlSummary,
    ]);
    // Only a relaunched row can be edited in place: a live replica forks.
    const launched = await openWindow(
      previous,
      persisted,
      (account) =>
        account === previous
          ? [ownerCopy(probeCloudDraftId, 1, cloudText.content)]
          : [],
      file.projectInto("third"),
    );
    const disconnect = await connectOtherComputer(launched);
    await vi.waitFor(async () =>
      expect((await storeRow(probeCloudDraftId))?.hostRevision).toBe(1),
    );
    const { useLandingDraftStore } =
      await import("@/stores/home/landing-draft-store");
    const store = useLandingDraftStore.getState();
    if (edit === "text") {
      store.setDraftContent(probeCloudDraftId, content("edited here"), null);
    } else {
      store.addDraftResolvedFolders(probeCloudDraftId, [
        {
          path: "/work/added",
          name: "added",
          repoIdentifier: null,
          hostId: replicaOwner,
        },
      ]);
    }
    await launched.flushMirror();
    await untilSynced(probeCloudDraftId);
    await launched.flushProjection();
    expect(
      (await file.readWindows())
        .landingProjection("third")
        .landingDrafts.find((row) => row.id === probeCloudDraftId),
    ).not.toHaveProperty("cloudCopy");
    disconnect();

    await changeAccount(launched, incoming);
    await mountCloud(launched, emptyCloud);

    // The unedited copy leaving shows that B's listing has swept.
    await vi.waitFor(() =>
      expect(rowIds(launched)).not.toContain(controlCopyId),
    );
    expect(rowIds(launched)).toEqual([probeCloudDraftId]);
    expect((await storeRow(probeCloudDraftId))?.cloudCopy).toBeUndefined();
  },
);
