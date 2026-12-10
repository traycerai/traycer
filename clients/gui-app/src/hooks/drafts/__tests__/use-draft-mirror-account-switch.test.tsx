import { act } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import { DRAFT_UPSERT_DEBOUNCE_MS } from "@/lib/drafts/draft-mirror-timing";
import {
  acknowledgedProjection,
  afterLandingApply,
  content,
  distinctListing,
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
    distinctListing,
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
    distinctListing,
    acknowledgedProjection,
  );
  const second = await openWindow(
    previous,
    savedWindows.landingProjection("second"),
    distinctListing,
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

it("keeps a fork's debounced keystroke with its author until that account returns", async () => {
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
      editAccount: accountBucketHash(previous),
      content: content("my edit"),
    }),
  );
  const cold = await openWindow(
    incoming,
    reopened,
    replicaListing,
    acknowledgedProjection,
  );
  const incomingTransport = warm.attachTransport(incoming);
  await afterLandingApply(() =>
    expect(cold.transport.sessions).toHaveLength(1),
  );
  await afterLandingApply(() =>
    expect(incomingTransport.sessions).toHaveLength(1),
  );
  await vi.advanceTimersByTimeAsync(DRAFT_UPSERT_DEBOUNCE_MS);
  expect(
    cold.writes().filter(({ draft }) => draft.draftId === "local-fork"),
  ).toEqual([]);
  expect(
    warm.writes().filter(({ draft }) => draft.draftId === "local-fork"),
  ).toEqual([]);

  warm.oldWrite.resolve();
  warm.switchBack();
  const returningTransport = warm.attachTransport(previous);
  await afterLandingApply(() =>
    expect(returningTransport.sessions).toHaveLength(1),
  );
  await vi.advanceTimersByTimeAsync(DRAFT_UPSERT_DEBOUNCE_MS);
  const publication = warm
    .writes()
    .find(
      ({ owner, draft }) =>
        owner === previous && draft.draftId === "local-fork",
    )?.draft;
  expect(publication?.kind).toBe("landing");
  expect(publication?.supersedes).toBeNull();
  expect(
    publication?.kind === "landing" && publication.portable.content,
  ).toEqual(content("my edit"));
});

it("keeps the author of a queued home editor change through sign-out and the next sign-in", async () => {
  const renderer = await openWindow(
    previous,
    savedProjection,
    distinctListing,
    acknowledgedProjection,
  );
  await afterLandingApply(() =>
    expect(renderer.transport.sessions).toHaveLength(1),
  );

  renderer.queueLandingEdit("outgoing-clean", "queued keystroke by A");
  renderer.signOut();
  renderer.switchAccount();

  expect(renderer.landingEditAccount("outgoing-clean")).toBe(
    accountBucketHash(previous),
  );
  expect(renderer.rows()).toContainEqual({
    id: "outgoing-clean",
    body: content("queued keystroke by A"),
    hostRevision: 0,
  });

  const incomingTransport = renderer.attachTransport(incoming);
  await afterLandingApply(() =>
    expect(incomingTransport.sessions).toHaveLength(1),
  );
  await vi.advanceTimersByTimeAsync(DRAFT_UPSERT_DEBOUNCE_MS);
  expect(
    renderer.writes().filter(({ draft }) => draft.draftId === "outgoing-clean"),
  ).toEqual([]);
  expect(renderer.landingEditAccount("outgoing-clean")).toBe(
    accountBucketHash(previous),
  );

  renderer.oldWrite.resolve();
  renderer.switchBack();
  const returningTransport = renderer.attachTransport(previous);
  await afterLandingApply(() =>
    expect(returningTransport.sessions).toHaveLength(1),
  );
  await vi.advanceTimersByTimeAsync(DRAFT_UPSERT_DEBOUNCE_MS);
  const returnedWrites = renderer
    .writes()
    .filter(({ draft }) => draft.draftId === "outgoing-clean");
  expect(returnedWrites).toHaveLength(1);
  expect(returnedWrites[0]).toMatchObject({
    owner: previous,
    draft: {
      draftId: "outgoing-clean",
      portable: { content: content("queued keystroke by A") },
    },
  });
});

it("does not assign a queued home edit made while signed out to the next account", async () => {
  const renderer = await openWindow(
    previous,
    savedProjection,
    distinctListing,
    acknowledgedProjection,
  );
  await afterLandingApply(() =>
    expect(renderer.transport.sessions).toHaveLength(1),
  );

  renderer.signOut();
  renderer.queueLandingEdit("outgoing-clean", "typed while signed out");
  renderer.switchAccount();

  expect(renderer.landingEditAccount("outgoing-clean")).toBeUndefined();
  expect(renderer.rows()).toContainEqual({
    id: "outgoing-clean",
    body: content("typed while signed out"),
    hostRevision: 0,
  });
});

it("lets B claim a later real home editor change and save it as B", async () => {
  const renderer = await openWindow(
    previous,
    savedProjection,
    distinctListing,
    acknowledgedProjection,
  );
  await afterLandingApply(() =>
    expect(renderer.transport.sessions).toHaveLength(1),
  );
  renderer.queueLandingEdit("outgoing-clean", "first edited by A");
  renderer.switchAccount();
  const incomingTransport = renderer.attachTransport(incoming);
  await afterLandingApply(() =>
    expect(incomingTransport.sessions).toHaveLength(1),
  );
  await vi.advanceTimersByTimeAsync(DRAFT_UPSERT_DEBOUNCE_MS);

  renderer.queueLandingEdit("outgoing-clean", "then edited by B");
  await vi.advanceTimersByTimeAsync(DRAFT_UPSERT_DEBOUNCE_MS);
  expect(renderer.landingEditAccount("outgoing-clean")).toBe(
    accountBucketHash(incoming),
  );
  await renderer.flushMirror();

  const bWrites = renderer
    .writes()
    .filter(({ draft }) => draft.draftId === "outgoing-clean");
  expect(bWrites).toHaveLength(1);
  expect(bWrites[0]).toMatchObject({
    owner: incoming,
    draft: { portable: { content: content("then edited by B") } },
  });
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
