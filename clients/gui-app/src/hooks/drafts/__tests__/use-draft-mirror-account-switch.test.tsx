import { act } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { DRAFT_UPSERT_DEBOUNCE_MS } from "@/lib/drafts/draft-mirror-timing";
import type { CloudDraftTurnInput } from "@/lib/drafts/cloud-draft-read-admission";
import {
  acknowledgedProjection,
  afterLandingApply,
  content,
  distinctListing,
  flaggedDraftId,
  flaggedListing,
  flaggedProjection,
  hostDraft,
  incoming,
  openWindow,
  previous,
  replicaListing,
  replicaOwner,
  savedProjection,
  savedWindowFile,
} from "./draft-mirror-account-switch.fixture";

it("lists the incoming account in both windows and converges to its relaunch view", async () => {
  const { windows: savedWindows, readWindows } = await savedWindowFile();
  const restarted = await readWindows();
  const relaunch = await openWindow(
    incoming,
    restarted.landingProjection("first"),
    { checked: distinctListing },
    acknowledgedProjection,
  );
  await afterLandingApply(() =>
    expect(relaunch.rows()).toEqual([
      { id: "device-draft", body: content("device-draft"), hostRevision: 0 },
      {
        id: "incoming-clean",
        body: content("incoming-clean"),
        hostRevision: 1,
      },
      {
        id: "outgoing-dirty",
        body: content("outgoing-dirty"),
        hostRevision: 2,
      },
    ]),
  );
  const expected = relaunch.rows();

  const first = await openWindow(
    previous,
    savedWindows.landingProjection("first"),
    { checked: distinctListing },
    acknowledgedProjection,
  );
  const second = await openWindow(
    previous,
    savedWindows.landingProjection("second"),
    { checked: distinctListing },
    acknowledgedProjection,
  );
  const windows = [first, second];
  for (const renderer of windows) {
    await vi.advanceTimersByTimeAsync(DRAFT_UPSERT_DEBOUNCE_MS);
    expect(renderer.writes()).toHaveLength(1);
    expect(renderer.listedAccounts()).toEqual([previous]);
    expect(renderer.transport.sessions).toHaveLength(1);
  }

  for (const renderer of windows) renderer.switchAccount();
  for (const renderer of windows) {
    expect(renderer.transport.isClosed()).toBe(false);
    expect(renderer.transport.sessions.map(({ closed }) => closed)).toEqual([
      true,
    ]);
    expect(renderer.listedAccounts()).toEqual([previous]);
    const incomingTransport = renderer.attachTransport(incoming);
    await afterLandingApply(() =>
      expect(incomingTransport.sessions).toHaveLength(1),
    );
    await afterLandingApply(() => expect(renderer.rows()).toEqual(expected));
    expect(renderer.listedAccounts()).toEqual([previous, incoming]);
    await act(() => {
      renderer.oldWrite.resolve();
      return renderer.oldWrite.promise;
    });
    expect(renderer.rows()).toEqual(expected);
  }
});

it("applies the incoming account's lower revision of a listed draft in both windows", async () => {
  const { windows, readWindows } = await savedWindowFile();
  const listing = (owner: string | null): DraftDocument[] => {
    const row = hostDraft("outgoing-clean");
    return [
      {
        ...row,
        revision: owner === previous ? 8 : 2,
        portable: {
          ...row.portable,
          content: content(owner === previous ? "old text" : "new text"),
        },
      },
    ];
  };
  const freshWindows = await readWindows();
  const first = await openWindow(
    previous,
    windows.landingProjection("first"),
    listing,
    acknowledgedProjection,
  );
  const second = await openWindow(
    previous,
    windows.landingProjection("second"),
    listing,
    acknowledgedProjection,
  );
  for (const warm of [first, second]) {
    await afterLandingApply(() =>
      expect(warm.transport.sessions).toHaveLength(1),
    );
    expect(warm.rows()).toContainEqual({
      id: "outgoing-clean",
      body: content("old text"),
      hostRevision: 8,
    });
    warm.switchAccount();
  }
  for (const [id, warm] of [
    ["first", first],
    ["second", second],
  ] as const) {
    const transport = warm.attachTransport(incoming);
    await afterLandingApply(() => expect(transport.sessions).toHaveLength(1));
    const cold = await openWindow(
      incoming,
      freshWindows.landingProjection(id),
      listing,
      acknowledgedProjection,
    );
    await afterLandingApply(() =>
      expect(cold.transport.sessions).toHaveLength(1),
    );
    expect(cold.rows()).toContainEqual({
      id: "outgoing-clean",
      body: content("new text"),
      hostRevision: 2,
    });
    await afterLandingApply(() => expect(warm.rows()).toEqual(cold.rows()));
  }
});

it("discards a frame admitted before the mirror ended even when its account returns", async () => {
  const renderer = await openWindow(
    previous,
    savedProjection,
    distinctListing,
    acknowledgedProjection,
  );
  await afterLandingApply(() =>
    expect(renderer.transport.sessions).toHaveLength(1),
  );
  await renderer.finishOldFrameAfterRoundTrip();
  expect(renderer.rows().map(({ id }) => id)).not.toContain("stale-frame");
});

it("starts a new mirror when React batches a switch away and back", async () => {
  const renderer = await openWindow(
    previous,
    savedProjection,
    distinctListing,
    acknowledgedProjection,
  );
  await afterLandingApply(() =>
    expect(renderer.transport.sessions).toHaveLength(1),
  );
  renderer.roundTripAccount();
  await afterLandingApply(() =>
    expect(renderer.transport.sessions.map(({ closed }) => closed)).toEqual([
      true,
      false,
    ]),
  );
  expect(renderer.listedAccounts()).toEqual([previous, previous]);
});

it("starts a new browser mirror when React batches a switch away and back", async () => {
  const browser = await openWindow(
    previous,
    savedProjection,
    distinctListing,
    null,
  );
  await afterLandingApply(() =>
    expect(browser.transport.sessions).toHaveLength(1),
  );
  browser.roundTripAccount();
  await afterLandingApply(() =>
    expect(browser.transport.sessions.map(({ closed }) => closed)).toEqual([
      true,
      false,
    ]),
  );
  expect(browser.listedAccounts()).toEqual([previous, previous]);
});

it("leaves browser-persisted mirror revisions in place across a switch", async () => {
  const browser = await openWindow(
    previous,
    savedProjection,
    distinctListing,
    null,
  );
  await afterLandingApply(() =>
    expect(browser.transport.sessions).toHaveLength(1),
  );
  const savedRows = browser.storedBrowserDrafts();
  expect(savedRows).toContain('"hostRevision":1');
  browser.switchAccount();
  expect(browser.storedBrowserDrafts()).toBe(savedRows);
});

it("publishes the fork's last keystroke through the next account with no ancestor pointer", async () => {
  const { projectInto, readWindows, windows } = await savedWindowFile();
  const warm = await openWindow(
    previous,
    windows.landingProjection("first"),
    { checked: replicaListing },
    projectInto("first"),
  );
  await afterLandingApply(() =>
    expect(warm.transport.sessions).toHaveLength(1),
  );
  expect(warm.forkReplica()).toBe(true);
  await warm.flushProjection();
  warm.queueForkEdit();
  warm.switchAccount();
  // Main had only the earlier fork at the switch. The runtime flush delivers
  // the pending text before the incoming mirror can list.
  await warm.flushProjection();
  const reopened = (await readWindows()).landingProjection("first");
  expect(reopened.landingDrafts).toContainEqual(
    expect.objectContaining({
      id: "local-fork",
      localContentEdit: true,
      content: content("my edit"),
    }),
  );
  const cold = await openWindow(
    incoming,
    reopened,
    { checked: replicaListing },
    acknowledgedProjection,
  );
  warm.attachTransport(incoming);
  for (const renderer of [cold, warm]) {
    await afterLandingApply(() => {
      const publication = renderer
        .writes()
        .find(
          ({ owner, draft }) =>
            owner === incoming && draft.draftId === "local-fork",
        )?.draft;
      expect(publication?.kind).toBe("landing");
      expect(publication?.supersedes).toBeNull();
      expect(
        publication?.kind === "landing" && publication.portable.content,
      ).toEqual(content("my edit"));
    });
  }
});

it("keeps a saved replica whose owner is different from the host listing it", async () => {
  const { projectInto, readWindows, windows } = await savedWindowFile();
  const warm = await openWindow(
    previous,
    windows.landingProjection("first"),
    replicaListing,
    projectInto("first"),
  );
  await afterLandingApply(() =>
    expect(warm.transport.sessions).toHaveLength(1),
  );
  await warm.flushProjection();
  const reopened = (await readWindows()).landingProjection("first");
  expect(reopened.landingDrafts).toContainEqual(
    expect.objectContaining({
      id: "outgoing-clean",
      mirrorHostId: replicaOwner,
    }),
  );
  const cold = await openWindow(
    incoming,
    reopened,
    replicaListing,
    acknowledgedProjection,
  );
  await afterLandingApply(() =>
    expect(cold.transport.sessions).toHaveLength(1),
  );
  warm.switchAccount();
  const transport = warm.attachTransport(incoming);
  await afterLandingApply(() => expect(transport.sessions).toHaveLength(1));
  expect(warm.rows()).toContainEqual(
    expect.objectContaining({ id: "outgoing-clean", hostRevision: 0 }),
  );
  expect(warm.rows().map(({ id }) => id)).toEqual(
    cold.rows().map(({ id }) => id),
  );
});

it("discards an abandoned cloud head after its account returns", async () => {
  const renderer = await openWindow(
    previous,
    savedProjection,
    distinctListing,
    acknowledgedProjection,
  );
  await afterLandingApply(() =>
    expect(renderer.transport.sessions).toHaveLength(1),
  );
  const summary: CloudChatSummary = {
    identity: {
      taskId: "scp_TESTDRAFTSSCOPEID000001",
      chatId: "cloud-draft",
      ownerUserId: previous,
    },
    ownerHostId: replicaOwner,
    createdAt: 1,
    visibility: "private",
    title: null,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: "ab".repeat(32),
    publishedAt: 1,
    throughRecordSeq: 1,
    isOwnedByViewer: true,
  };
  await renderer.finishAbandonedCloudHead(summary, {
    ...hostDraft(summary.identity.chatId),
    ownerHostId: replicaOwner,
    origin: "replica",
  });
  expect(renderer.rows().map(({ id }) => id)).not.toContain(
    summary.identity.chatId,
  );
});

function backgroundTurn(chatId: string): CloudDraftTurnInput {
  return {
    chatId,
    identityKey: chatId,
    headSha256: "head",
    isFocused: undefined,
    isCurrent: () => true,
  };
}

it("admits four cloud-draft reads when the signed-in account changes while four reads are in flight", async () => {
  const renderer = await openWindow(
    previous,
    savedProjection,
    distinctListing,
    acknowledgedProjection,
  );
  const admission = await import("@/lib/drafts/cloud-draft-read-admission");
  admission.resetCloudDraftReadAdmissionForTests();
  for (let index = 0; index < 4; index += 1) {
    const held = admission.claimCloudDraftTurn(backgroundTurn(`held-${index}`));
    if (held === null || held.status !== "go") {
      throw new Error("a read slot was not free before the account change");
    }
  }
  renderer.switchAccount();
  const claimed = [0, 1, 2, 3].map((index) =>
    admission.claimCloudDraftTurn(backgroundTurn(`next-${index}`)),
  );
  expect(
    claimed.map((outcome) => (outcome === null ? "waiting" : outcome.status)),
  ).toEqual(["go", "go", "go", "go"]);
});

it("keeps a draft closed on this device out of every host call and out of the other account's tabs and chip, and flagged when its account returns", async () => {
  const renderer = await openWindow(
    previous,
    flaggedProjection,
    flaggedListing,
    acknowledgedProjection,
  );
  await afterLandingApply(() =>
    expect(renderer.transport.sessions).toHaveLength(1),
  );
  await vi.advanceTimersByTimeAsync(DRAFT_UPSERT_DEBOUNCE_MS);
  expect(renderer.row(flaggedDraftId)).toMatchObject({
    closed: false,
    closedOnThisDevice: true,
    content: content(flaggedDraftId),
  });
  expect(renderer.strip()).not.toContain(flaggedDraftId);
  expect(renderer.chip()).toContain(flaggedDraftId);

  renderer.switchAccount();
  const incomingTransport = renderer.attachTransport(incoming);
  await afterLandingApply(() =>
    expect(incomingTransport.sessions).toHaveLength(1),
  );
  expect(renderer.rows().map(({ id }) => id)).not.toContain(flaggedDraftId);
  expect(renderer.strip()).not.toContain(flaggedDraftId);
  expect(renderer.chip()).not.toContain(flaggedDraftId);

  renderer.switchBack();
  const returned = renderer.attachTransport(previous);
  await afterLandingApply(() => expect(returned.sessions).toHaveLength(1));
  expect(renderer.row(flaggedDraftId)).toMatchObject({
    closed: false,
    closedOnThisDevice: true,
    content: content(flaggedDraftId),
  });
  expect(renderer.strip()).not.toContain(flaggedDraftId);

  // Nothing sent to either account's host, write, delete or tombstone, names
  // the flag.
  const calls = renderer.hostCalls();
  expect(calls.map(({ owner }) => owner)).toEqual(
    expect.arrayContaining([previous, incoming]),
  );
  expect(JSON.stringify(calls.map(({ params }) => params))).not.toContain(
    "closedOnThisDevice",
  );
  expect(
    calls.filter(
      ({ method, params }) =>
        method !== "drafts.list" &&
        JSON.stringify(params).includes(flaggedDraftId),
    ),
  ).toEqual([]);
});
