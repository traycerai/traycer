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
  savedWindowFileWithAccountBindings,
} from "./draft-mirror-account-switch.fixture";

it("keeps each desktop window's typed draft in its own strip when the host lists both", async () => {
  const file = await savedWindowFile();
  const ownIds = { first: "window-first-draft", second: "window-second-draft" };
  const projections = {
    first: file.windows.landingProjection("first"),
    second: file.windows.landingProjection("second"),
  };
  for (const windowId of ["first", "second"] as const) {
    const savedRow = projections[windowId].landingDrafts[0];
    const ownId = ownIds[windowId];
    projections[windowId] = {
      ...projections[windowId],
      landingDrafts: [
        {
          ...savedRow,
          id: ownId,
          content: content(`typed in ${windowId}`),
          mirrorHostId: host.hostId,
          localContentEdit: true,
        },
      ],
      activeLandingDraftId: ownId,
    };
  }
  const listing = () => [hostDraft(ownIds.first), hostDraft(ownIds.second)];
  const first = await openWindow(
    previous,
    projections.first,
    { checked: listing },
    acknowledgedProjection,
  );
  await first.installTabStrip();
  await afterLandingApply(() => expect(first.tabs()).toEqual([ownIds.first]));
  const second = await openWindow(
    previous,
    projections.second,
    { checked: listing },
    acknowledgedProjection,
  );
  await second.installTabStrip();

  await afterLandingApply(() => {
    expect(first.tabs()).toEqual([ownIds.first]);
    expect(second.tabs()).toEqual([ownIds.second]);
    expect(first.row(ownIds.second)).toMatchObject({
      closedOnThisDevice: true,
    });
    expect(second.row(ownIds.first)).toMatchObject({
      closedOnThisDevice: true,
    });
  });
  expect(first.row(ownIds.first)?.content).toEqual(content("typed in first"));
  expect(second.row(ownIds.second)?.content).toEqual(
    content("typed in second"),
  );
});

it("restores three open drafts after a browser and desktop account round trip", async () => {
  const browserIds = ["outgoing-clean", "outgoing-dirty", "device-draft"];
  const browser = await openWindow(
    previous,
    savedProjection,
    {
      checked: (owner) =>
        owner === previous ? browserIds.map((id) => hostDraft(id)) : [],
    },
    null,
  );
  await browser.installTabStrip();
  await afterLandingApply(() =>
    expect(browser.tabs().sort()).toEqual([...browserIds].sort()),
  );
  expect(browser.storedBrowserDrafts()).not.toBeNull();

  browser.signOut();
  browser.switchAccount();
  await afterLandingApply(() => expect(browser.rows()).toEqual([]));
  browser.signOut();
  browser.switchBack();
  await afterLandingApply(() =>
    expect(browser.tabs().sort()).toEqual([...browserIds].sort()),
  );
  for (const id of browserIds) {
    expect(browser.row(id)?.closedOnThisDevice).not.toBe(true);
  }

  const file = await savedWindowFileWithAccountBindings();
  await file.admit(file.windows, previous, ["first", "second"]);
  const initial = file.windows.landingProjection("first");
  expect(initial.landingDrafts.map(({ id }) => id).sort()).toEqual(
    [...browserIds].sort(),
  );
  const desktop = await openWindow(
    previous,
    initial,
    {
      checked: (owner) =>
        owner === previous ? browserIds.map((id) => hostDraft(id)) : [],
    },
    file.projectInto("first"),
  );
  await desktop.installTabStrip();
  await afterLandingApply(() =>
    expect(desktop.tabs()).toEqual([browserIds[0]]),
  );
  for (const id of browserIds.slice(1)) desktop.openDraft(id);
  await desktop.flushProjection();
  expect(desktop.tabs().sort()).toEqual([...browserIds].sort());
  expect(
    file.windows
      .landingProjection("first")
      .landingDrafts.every((draft) => draft.closedOnThisDevice !== true),
  ).toBe(true);
  file.signOut();
  await file.admit(file.windows, incoming, ["first", "second"]);
  expect(file.windows.landingProjection("first").landingDrafts).toEqual([]);
  expect(file.windows.landingProjection("second").landingDrafts).toEqual([]);
  file.signOut();
  await file.admit(file.windows, previous, ["first", "second"]);
  const restoredFirst = file.windows.landingProjection("first");
  expect(restoredFirst.landingDrafts.map(({ id }) => id).sort()).toEqual(
    [...browserIds].sort(),
  );
  expect(
    restoredFirst.landingDrafts.some(
      (draft) => draft.closedOnThisDevice === true,
    ),
  ).toBe(false);
  const restoredSecond = file.windows.landingProjection("second");
  expect(
    restoredSecond.landingDrafts
      .filter((draft) => draft.closedOnThisDevice === true)
      .map(({ id }) => id)
      .sort(),
  ).toEqual(browserIds.slice(1).sort());
  for (const id of browserIds.slice(1)) {
    expect(
      restoredSecond.landingDrafts.find((draft) => draft.id === id),
    ).toMatchObject({ closedOnThisDevice: true, content: content(id) });
  }
  const restoredRenderer = await openWindow(
    previous,
    restoredFirst,
    {
      checked: (owner) =>
        owner === previous ? browserIds.map((id) => hostDraft(id)) : [],
    },
    file.projectInto("first"),
  );
  await restoredRenderer.installTabStrip();
  await afterLandingApply(() =>
    expect(restoredRenderer.tabs().sort()).toEqual([...browserIds].sort()),
  );
});

it("keeps persisted A drafts out of B's blank renderer when the host listing fails", async () => {
  const file = await savedWindowFileWithAccountBindings();
  const { windows, projectInto, readWindows, admit } = file;
  await windows.update("first", {
    activeLandingDraftId: "outgoing-clean",
    activeRoute: "/draft/outgoing-clean",
  });
  await admit(windows, previous, ["first", "second"]);
  const initialAdmission = file.admissions.current();
  const activeSelectionWrite = projectInto("first").update({
    landingAdmissionId:
      initialAdmission.writeAdmissionId ?? initialAdmission.admissionId,
    activeLandingDraftId: "outgoing-clean",
    activeRoute: "/draft/outgoing-clean",
  });
  await projectInto("first").flushDisk();
  await activeSelectionWrite;

  expect(windows.get("first")).toMatchObject({
    activeLandingDraftId: "outgoing-clean",
    activeRoute: "/draft/outgoing-clean",
  });

  const persisted = windows
    .get("first")
    .landingDrafts.find(({ id }) => id === "outgoing-clean");
  expect(persisted?.content).toEqual(content("outgoing-clean"));
  expect(
    windows
      .get("second")
      .landingDrafts.find(({ id }) => id === "outgoing-clean")?.content,
  ).toEqual(content("outgoing-clean"));

  const reopened = await readWindows();
  const { DesktopAuthSession } =
    await import("../../../../../desktop/src/electron-main/auth/desktop-auth-session");
  const { DesktopStateAdmissions } =
    await import("../../../../../desktop/src/electron-main/desktop-state/desktop-state-admissions");
  const incomingSession = new DesktopAuthSession();
  const incomingAdmissions = new DesktopStateAdmissions(incomingSession);
  const stopFollowing = reopened.followAccounts(incomingAdmissions);
  try {
    incomingSession.setVerified(
      {
        status: "signed-in",
        token: "synthetic-token-account-after",
        profile: {
          userId: incoming,
          userName: "Account account-after",
          email: "synthetic test identity",
        },
        credentialVersion: 0,
      },
      incomingSession.beginSet(),
    );
    const admission = incomingAdmissions.current();
    expect(admission.accountId).toBe(incoming);
    expect(
      incomingAdmissions.bind(
        "first",
        admission.admissionId,
        incoming,
        admission.clearRevision ?? 0,
      ),
    ).toBe(true);
    expect(
      await reopened.bindLandingAccount(
        "first",
        incoming,
        admission.admissionId,
      ),
    ).toBe(true);
    const projection = reopened.landingProjection("first");
    expect(projection).toMatchObject({
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    expect(projection.activeRoute?.startsWith("/draft/") ?? false).toBe(false);

    const renderer = await openWindow(
      incoming,
      projection,
      () => {
        throw new Error("synthetic host listing unavailable");
      },
      null,
    );
    await afterLandingApply(() => {
      expect(renderer.failedListingAccounts()).toContain(incoming);
    });
    expect(renderer.successfulListingAccounts()).toEqual([]);
    expect(renderer.rows()).toEqual([]);

    incomingSession.setVerified(
      {
        status: "signed-in",
        token: "synthetic-token-account-before",
        profile: {
          userId: previous,
          userName: "Account account-before",
          email: "synthetic test identity",
        },
        credentialVersion: 0,
      },
      incomingSession.beginSet(),
    );
    const returnedAdmission = incomingAdmissions.current();
    expect(returnedAdmission.accountId).toBe(previous);
    expect(
      incomingAdmissions.bind(
        "first",
        returnedAdmission.admissionId,
        previous,
        returnedAdmission.clearRevision ?? 0,
      ),
    ).toBe(true);
    expect(
      await reopened.bindLandingAccount(
        "first",
        previous,
        returnedAdmission.admissionId,
      ),
    ).toBe(true);
    const restored = reopened.landingProjection("first");
    expect(restored.landingDrafts.map(({ id }) => id)).toContain(
      "outgoing-clean",
    );
    expect(restored).toMatchObject({
      activeLandingDraftId: "outgoing-clean",
      activeRoute: "/draft/outgoing-clean",
    });
  } finally {
    stopFollowing();
    incomingAdmissions.dispose();
  }
});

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
    name: "keeps an installed draft adopted before the switch but not published",
    adoptedBeforeSwitch: true,
  },
  {
    name: "adopts an installed draft that had no host before the switch",
    adoptedBeforeSwitch: false,
  },
])("$name", async ({ adoptedBeforeSwitch }) => {
  const { projectInto, readWindows, windows } = await savedWindowFile();
  const warm = await openWindow(
    previous,
    windows.landingProjection("first"),
    { checked: () => [] },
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

  warm.switchAccount();
  warm.bindAdoptionHost(host.hostId);
  const next = warm.attachTransport(incoming);
  await afterLandingApply(() => expect(next.sessions).toHaveLength(1));
  await afterLandingApply(() =>
    expect(warm.rows()).toContainEqual({
      id,
      body: content("restored text"),
      hostRevision: 2,
    }),
  );
  expect(writes().filter(({ owner }) => owner === incoming)).toMatchObject([
    {
      draft: {
        portable: {
          content: content("restored text"),
        },
      },
      owner: incoming,
    },
  ]);
  warm.oldWrite.resolve();
  await outgoingFlush;
  await warm.flushProjection();
  const acknowledged = await onDisk();
  expect(acknowledged).toMatchObject({
    content: content("restored text"),
    mirrorHostId: host.hostId,
  });
  expect(acknowledged?.localContentEdit).toBeUndefined();
});

it("keeps an installed edit on disk without an unchecked write to a legacy host", async () => {
  const { projectInto, readWindows, windows } = await savedWindowFile();
  const renderer = await openWindow(
    previous,
    windows.landingProjection("first"),
    () => [],
    projectInto("first"),
  );
  await afterLandingApply(() =>
    expect(renderer.transport.sessions).toHaveLength(1),
  );
  const id = "installed-draft";
  renderer.installDraft(id);
  await renderer.flushMirror();
  await renderer.flushProjection();
  expect(renderer.writes()).toEqual([]);
  const reopened = (await readWindows()).landingProjection("first");
  expect(reopened.landingDrafts.find((draft) => draft.id === id)).toMatchObject(
    {
      content: content("restored text"),
      localContentEdit: true,
      mirrorHostId: host.hostId,
    },
  );
});

it("saves a browser install that exactly fits the existing storage quota", async () => {
  const browser = await openWindow(
    previous,
    { ...savedProjection, landingDrafts: [] },
    () => [],
    null,
  );
  const { landingDraftKey } = await import("@/lib/persist");
  const { resetLandingDraftsForTests } =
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
  const available = expected.length + landingDraftKey(previous).length;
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
