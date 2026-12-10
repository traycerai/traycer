import { act } from "@testing-library/react";
import { expect, it } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import type { DesktopPerWindowLandingDraft } from "@/lib/windows/types";
import {
  afterLandingApply,
  content,
  host,
  hostDraft,
  incoming,
  openWindow,
  previous,
  savedProjection,
  savedWindowFile,
} from "./draft-mirror-account-switch.fixture";

const HASH_PREVIOUS = accountBucketHash(previous);
const EDITED = "outgoing-clean";

/** `previous` lists its saved draft; nobody else lists anything. */
const outgoingListing = (owner: string | null): DraftDocument[] =>
  owner === previous ? [hostDraft(EDITED)] : [];

async function landingStore() {
  const { useLandingDraftStore } =
    await import("@/stores/home/landing-draft-store");
  return useLandingDraftStore;
}

async function landingRow(id: string) {
  const store = await landingStore();
  return store.getState().drafts.find((draft) => draft.id === id);
}

async function typeInto(id: string, text: string): Promise<void> {
  const store = await landingStore();
  act(() => store.getState().setDraftContent(id, content(text), null));
}

/** Main hands this window an unsent draft it kept. */
async function handBack(
  id: string,
  mirror: Pick<
    DesktopPerWindowLandingDraft,
    "mirrorHostId" | "localContentEdit" | "editAccount"
  >,
): Promise<void> {
  const { applyLandingDraftDesktopProjection } =
    await import("@/stores/home/landing-draft-store");
  act(() =>
    applyLandingDraftDesktopProjection({
      ...savedProjection,
      landingDrafts: [
        {
          id,
          content: content("handed back"),
          selection: null,
          lastTouchedAt: 2,
          settings: null,
          workspace: null,
          closed: false,
          ...mirror,
        },
      ],
      landingDraftsRestored: [id],
    }),
  );
}

/** The first desktop window as `previous`, over the saved window file. */
async function openPrevious() {
  const file = await savedWindowFile();
  const window = await openWindow(
    previous,
    file.windows.landingProjection("first"),
    outgoingListing,
    file.projectInto("first"),
  );
  await afterLandingApply(() =>
    expect(window.transport.sessions).toHaveLength(1),
  );
  const onDisk = async (id: string) =>
    (await file.readWindows())
      .landingProjection("first")
      .landingDrafts.find((draft) => draft.id === id);
  return { ...file, window, onDisk };
}

type OpenedWindow = Awaited<ReturnType<typeof openWindow>>;

const sentFor = (window: OpenedWindow, id: string) =>
  window
    .writes()
    .filter(({ draft }) => draft.draftId === id)
    .map(({ owner }) => owner);

async function switchToIncoming(window: OpenedWindow): Promise<void> {
  window.switchAccount();
  const transport = window.attachTransport(incoming);
  await afterLandingApply(() => expect(transport.sessions).toHaveLength(1));
  await window.settleBootstrap();
}

async function returnToPrevious(window: OpenedWindow): Promise<void> {
  window.oldWrite.resolve();
  window.switchBack();
  const transport = window.attachTransport(previous);
  await afterLandingApply(() => expect(transport.sessions).toHaveLength(1));
}

it("saves an unsent desktop landing edit only once its account signs in again", async () => {
  const { window } = await openPrevious();
  await typeInto(EDITED, "unsent by previous");
  await window.flushProjection();

  await switchToIncoming(window);
  await window.flushMirror();
  expect(sentFor(window, EDITED)).toEqual([]);
  expect(await landingRow(EDITED)).toMatchObject({
    content: content("unsent by previous"),
    editAccount: HASH_PREVIOUS,
  });
  const { landingDraftIsDirty } =
    await import("@/stores/home/landing-draft-store");
  expect(landingDraftIsDirty(EDITED)).toBe(true);

  await returnToPrevious(window);
  await afterLandingApply(() =>
    expect(sentFor(window, EDITED)).toEqual([previous]),
  );
  await window.flushMirror();
  expect(sentFor(window, EDITED)).toEqual([previous]);
});

it("saves an unsent desktop landing edit only as its account after a restart under another", async () => {
  const { window, readWindows, projectInto, onDisk } = await openPrevious();
  await typeInto(EDITED, "unsent by previous");
  await window.flushProjection();
  expect((await onDisk(EDITED))?.editAccount).toBe(HASH_PREVIOUS);

  const other = await openWindow(
    incoming,
    (await readWindows()).landingProjection("first"),
    () => [],
    projectInto("first"),
  );
  await afterLandingApply(() =>
    expect(other.transport.sessions).toHaveLength(1),
  );
  await other.settleBootstrap();
  expect(sentFor(other, EDITED)).toEqual([]);
  await other.flushProjection();

  const author = await openWindow(
    previous,
    (await readWindows()).landingProjection("first"),
    () => [],
    projectInto("first"),
  );
  author.oldWrite.resolve();
  await afterLandingApply(() =>
    expect(sentFor(author, EDITED)).toEqual([previous]),
  );
  await author.flushMirror();
  expect(sentFor(author, EDITED)).toEqual([previous]);
});

it("leaves another account's unsent unadopted landing draft unadopted", async () => {
  const { window } = await openPrevious();
  window.bindAdoptionHost(null);
  window.installDraft("unadopted-draft");
  await window.flushProjection();
  window.switchAccount();
  window.installDraft("incoming-draft");
  window.bindAdoptionHost(host.hostId);
  const transport = window.attachTransport(incoming);
  await afterLandingApply(() => expect(transport.sessions).toHaveLength(1));
  await window.settleBootstrap();

  // The same bootstrap adopted and saved the incoming account's own draft.
  expect(sentFor(window, "incoming-draft")).toEqual([incoming]);
  expect((await landingRow("unadopted-draft"))?.adoption).toEqual({
    state: "unadopted",
  });
});

it("names no account on a desktop landing draft once its save lands", async () => {
  const { window, onDisk } = await openPrevious();
  await typeInto(EDITED, "typed by previous");
  await window.flushProjection();
  expect((await onDisk(EDITED))?.editAccount).toBe(HASH_PREVIOUS);

  window.oldWrite.resolve();
  await window.flushMirror();
  expect(sentFor(window, EDITED)).toEqual([previous]);
  expect((await landingRow(EDITED))?.editAccount).toBeUndefined();
  await window.flushProjection();
  const saved = await onDisk(EDITED);
  expect(saved?.localContentEdit).toBeUndefined();
  expect(saved?.editAccount).toBeUndefined();
});

it("keeps the account on an unsent landing draft main hands back under another", async () => {
  const window = await openWindow(
    incoming,
    savedProjection,
    () => [],
    { update: () => Promise.resolve(true) },
  );

  await handBack("handed-back", {
    mirrorHostId: host.hostId,
    localContentEdit: true,
    editAccount: HASH_PREVIOUS,
  });
  await window.flushMirror();

  expect((await landingRow("handed-back"))?.editAccount).toBe(HASH_PREVIOUS);
  expect(sentFor(window, "handed-back")).toEqual([]);
});

it("records no account on a 1.5.x window-file edit taken in on adoption", async () => {
  const window = await openWindow(
    incoming,
    {
      ...savedProjection,
      landingDrafts: [
        {
          id: "window-file-edit",
          content: content("typed in 1.5.x"),
          selection: null,
          lastTouchedAt: 10,
          settings: null,
          workspace: null,
          closed: false,
        },
      ],
    },
    () => [],
    { update: () => Promise.resolve(true) },
  );
  window.bindAdoptionHost(null);
  const { applyIncomingDraftDocument } =
    await import("@/lib/drafts/draft-mirror-coordinator");

  const applied = applyIncomingDraftDocument(hostDraft("window-file-edit"));
  await afterLandingApply(() => undefined);
  await act(() => applied);

  expect(await landingRow("window-file-edit")).toMatchObject({
    content: content("typed in 1.5.x"),
    adoption: { state: "adopted", hostId: host.hostId },
  });
  const { landingDraftIsDirty } =
    await import("@/stores/home/landing-draft-store");
  expect(landingDraftIsDirty("window-file-edit")).toBe(true);
  expect((await landingRow("window-file-edit"))?.editAccount).toBeUndefined();
});
