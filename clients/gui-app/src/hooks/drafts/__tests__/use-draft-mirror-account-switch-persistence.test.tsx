import { act } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import type { DraftHeadReaderRecord } from "@traycer/protocol/persistence/draft/schemas";
import {
  acknowledgedProjection,
  afterLandingApply,
  content,
  distinctListing,
  host,
  hostDraft,
  incoming,
  openWindow,
  previous,
  probeCloudDraftId,
  probeCloudHead,
  probeCloudSummary,
  replicaOwner,
  savedProjection,
  savedWindowFile,
} from "./draft-mirror-account-switch.fixture";

it("treats a saved caret move as clean when the incoming account lists drafts", async () => {
  const { projectInto, readWindows, windows } = await savedWindowFile();
  const warm = await openWindow(
    previous,
    windows.landingProjection("first"),
    distinctListing,
    projectInto("first"),
  );
  await afterLandingApply(() =>
    expect(warm.transport.sessions).toHaveLength(1),
  );
  warm.moveCaret();
  await warm.flushProjection();
  const reopened = (await readWindows()).landingProjection("first");
  const savedRow = reopened.landingDrafts.find(
    ({ id }) => id === "outgoing-clean",
  );
  expect(savedRow?.selection).toEqual({ from: 2, to: 2 });
  expect(savedRow?.localContentEdit).toBeUndefined();
  const cold = await openWindow(
    incoming,
    reopened,
    distinctListing,
    acknowledgedProjection,
  );
  await afterLandingApply(() =>
    expect(cold.transport.sessions).toHaveLength(1),
  );
  warm.switchAccount();
  const transport = warm.attachTransport(incoming);
  await afterLandingApply(() => expect(transport.sessions).toHaveLength(1));
  expect(warm.rows().map(({ id }) => id)).toEqual(
    cold.rows().map(({ id }) => id),
  );
  // The outgoing lease may already have written the caret while the snapshot
  // was flushing. The incoming session must treat the saved row as clean.
  expect(
    warm
      .writes()
      .filter(({ owner }) => owner === incoming)
      .map(({ draft }) => draft.draftId),
  ).not.toContain("outgoing-clean");
});

it("completes a browser cloud head across a batched account round trip", async () => {
  const renderer = await openWindow(
    previous,
    savedProjection,
    distinctListing,
    null,
  );
  const read = Promise.withResolvers<{
    kind: "ok";
    record: DraftHeadReaderRecord;
  }>();
  await renderer.mountCloudIngest(probeCloudSummary, () => read.promise);
  await afterLandingApply(() =>
    expect(renderer.cloudHeadReading(probeCloudSummary)).toBe(true),
  );
  renderer.roundTripAccount();
  await act(() => {
    read.resolve({ kind: "ok", record: probeCloudHead });
    return read.promise;
  });
  await afterLandingApply(() =>
    expect(renderer.rows()).toContainEqual(
      expect.objectContaining({
        id: probeCloudDraftId,
        body: content("account A cloud text"),
      }),
    ),
  );
  expect(renderer.cloudHeadReading(probeCloudSummary)).toBe(false);
});

it.each([
  {
    name: "rereads the returned account's cloud head when another account replaced the row",
    signOutBetween: false,
  },
  {
    name: "rereads the returned account's cloud head when both accounts signed out",
    signOutBetween: true,
  },
])("$name", async ({ signOutBetween }) => {
  const { projectInto, readWindows, windows } = await savedWindowFile();
  const listing = (owner: string | null): DraftDocument[] =>
    owner === incoming
      ? [
          {
            ...hostDraft(probeCloudDraftId),
            ownerHostId: replicaOwner,
            origin: "replica",
            portable: {
              ...hostDraft(probeCloudDraftId).portable,
              content: content("account B host text"),
            },
          },
        ]
      : [];
  const warm = await openWindow(
    previous,
    windows.landingProjection("first"),
    listing,
    projectInto("first"),
  );
  const warmReads = vi.fn(() =>
    Promise.resolve({ kind: "ok" as const, record: probeCloudHead }),
  );
  await warm.mountCloudIngest(probeCloudSummary, warmReads);
  const body = (
    rows: ReadonlyArray<{ readonly id: string; readonly body: unknown }>,
  ) => rows.find(({ id }) => id === probeCloudDraftId)?.body;
  await afterLandingApply(() =>
    expect(body(warm.rows())).toEqual(content("account A cloud text")),
  );
  await warm.flushProjection();
  if (signOutBetween) warm.signOut();
  warm.switchAccount();
  const b = warm.attachTransport(incoming);
  await afterLandingApply(() => expect(b.sessions).toHaveLength(1));
  expect(body(warm.rows())).toEqual(content("account B host text"));
  await warm.flushProjection();
  const persisted = (await readWindows()).landingProjection("first");
  expect(persisted.landingDrafts).toContainEqual(
    expect.objectContaining({
      id: probeCloudDraftId,
      content: content("account B host text"),
    }),
  );

  const cold = await openWindow(
    previous,
    persisted,
    listing,
    acknowledgedProjection,
  );
  await cold.mountCloudIngest(probeCloudSummary, () =>
    Promise.resolve({ kind: "ok", record: probeCloudHead }),
  );
  await afterLandingApply(() =>
    expect(body(cold.rows())).toEqual(content("account A cloud text")),
  );

  if (signOutBetween) warm.signOut();
  warm.switchBack();
  const a = warm.attachTransport(previous);
  await afterLandingApply(() => expect(a.sessions).toHaveLength(1));
  await afterLandingApply(() => expect(warm.rows()).toEqual(cold.rows()));
  expect(warmReads).toHaveBeenCalledTimes(2);
});

it.each([
  {
    name: "leaves an installed draft adopted before the switch for its account to publish",
    adoptedBeforeSwitch: true,
  },
  {
    name: "leaves an installed draft that had no host before the switch for its account to publish",
    adoptedBeforeSwitch: false,
  },
])("$name", async ({ adoptedBeforeSwitch }) => {
  const { projectInto, readWindows, windows } = await savedWindowFile();
  const warm = await openWindow(
    previous,
    windows.landingProjection("first"),
    () => [],
    projectInto("first"),
  );
  const id = "installed-draft";
  const writes = () =>
    warm.writes().filter(({ draft }) => draft.draftId === id);
  const onDisk = async () =>
    (await readWindows())
      .landingProjection("first")
      .landingDrafts.find((draft) => draft.id === id);
  await afterLandingApply(() =>
    expect(warm.transport.sessions).toHaveLength(1),
  );
  if (!adoptedBeforeSwitch) warm.bindAdoptionHost(null);
  warm.installDraft(id);
  const outgoingFlush = adoptedBeforeSwitch ? warm.flushMirror() : null;
  if (outgoingFlush !== null) {
    await afterLandingApply(() =>
      expect(writes().map(({ owner }) => owner)).toEqual([previous]),
    );
  }
  await warm.flushProjection();
  const beforeSwitch = await onDisk();
  expect(beforeSwitch?.content).toEqual(content("restored text"));
  expect(beforeSwitch?.mirrorHostId).toBe(
    adoptedBeforeSwitch ? host.hostId : undefined,
  );
  expect(beforeSwitch?.localContentEdit).toBe(true);
  const sentBeforeSwitch = writes().length;

  warm.switchAccount();
  warm.bindAdoptionHost(host.hostId);
  const next = warm.attachTransport(incoming);
  await afterLandingApply(() => expect(next.sessions).toHaveLength(1));
  await warm.settleBootstrap();
  expect(writes()).toHaveLength(sentBeforeSwitch);
  expect(warm.rows()).toContainEqual({
    id,
    body: content("restored text"),
    hostRevision: 0,
  });
  warm.oldWrite.resolve();
  await outgoingFlush;
  await warm.flushProjection();
  expect(await onDisk()).toMatchObject({
    content: content("restored text"),
    localContentEdit: true,
  });

  warm.switchBack();
  const returned = warm.attachTransport(previous);
  await afterLandingApply(() => expect(returned.sessions).toHaveLength(1));
  await afterLandingApply(() =>
    expect(writes()).toHaveLength(sentBeforeSwitch + 1),
  );
  await warm.flushMirror();
  expect(writes().slice(sentBeforeSwitch)).toMatchObject([
    {
      draft: { portable: { content: content("restored text") } },
      owner: previous,
    },
  ]);
  await warm.flushProjection();
  const acknowledged = await onDisk();
  expect(acknowledged).toMatchObject({
    content: content("restored text"),
    mirrorHostId: host.hostId,
  });
  expect(acknowledged?.localContentEdit).toBeUndefined();
});

it("saves a browser install that exactly fits the existing storage quota", async () => {
  const browser = await openWindow(
    previous,
    { ...savedProjection, landingDrafts: [] },
    () => [],
    null,
  );
  const { LANDING_DRAFT_PERSIST_KEY, resetLandingDraftsForTests } =
    await import("@/stores/home/landing-draft-store");
  const id = "browser-install";
  browser.installDraft(id);
  const payload = browser.storedBrowserDrafts();
  if (payload === null) throw new Error("expected the saved browser draft");
  const previousShape: unknown = JSON.parse(
    payload,
    (key: string, value: unknown) =>
      key === "localContentGeneration" ? undefined : value,
  );
  const expected = JSON.stringify(previousShape);

  act(() => resetLandingDraftsForTests());
  localStorage.clear();
  const quota = 5_000_000;
  const paddingKey = "quota-padding";
  const available = expected.length + LANDING_DRAFT_PERSIST_KEY.length;
  localStorage.setItem(
    paddingKey,
    "x".repeat(quota - paddingKey.length - available),
  );
  try {
    browser.installDraft(id);
    expect(browser.storedBrowserDrafts()).toBe(expected);
  } finally {
    localStorage.removeItem(paddingKey);
  }
});
