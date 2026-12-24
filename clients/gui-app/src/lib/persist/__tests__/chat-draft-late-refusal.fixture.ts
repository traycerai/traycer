import type { DraftRuntime } from "@/stores/home/draft-runtime-registry";
import { sameDraftHostContent } from "@/stores/home/landing-draft-content";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import { draftDocumentSchema } from "@traycer/protocol/host/drafts/schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  DRAFT_LIST_OPTIONS,
  RELEASED_DRAFT_UPSERT_OPTIONS,
} from "@/lib/drafts/draft-capability";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import { createHash } from "node:crypto";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import type { VerifiedDesktopAuthSessionSnapshot } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { z } from "zod";
import type { DesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import type { DesktopPerWindowSnapshot } from "@/lib/windows/types";
import { mkdir, readFile, rename, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import type { PerWindowStateChange } from "../../../../../desktop/src/electron-main/windows/per-window-state";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import {
  isLandingSendsFile,
  LandingSendsTestMain,
} from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";

import {
  annotationRecord,
  openChatWithMainAuth,
  payDisplacedInSibling,
  restartImageLedger,
} from "./chat-draft-send-recovery.fixture";

const harness = createMirroredDraftDeliveryHarness();
const { openRenderer } = harness;

interface RecoveryHarness {
  preferences: DesktopStateTestMain | null;
  retirements: LandingSendsTestMain | null;
  readonly cleanup: Array<() => void>;
  readonly openRenderer: (
    main: DesktopStateTestMain,
    ledger: LandingSendsTestMain,
    windowId: string,
  ) => Promise<Renderer>;
}

function waitForStoreChange(
  subscribe: (listener: () => void) => () => void,
  ready: () => boolean,
): Promise<void> {
  if (ready()) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = subscribe(() => {
      if (!ready()) return;
      unsubscribe();
      resolve();
    });
  });
}

async function waitForLateRefusalRestoration(
  renderer: Renderer,
  newer: JsonContent | null,
  actionId: string,
  content: JsonContent,
): Promise<void> {
  await waitForStoreChange(
    renderer.composer.useComposerDraftStore.subscribe,
    () =>
      sameDraftHostContent(
        renderer.composer.readComposerDraftSnapshot(address).content,
        newer ?? MESSAGE_CONTENT,
      ),
  );
  expect(renderer.composer.readComposerDraftSnapshot(address).content).toEqual(
    newer ?? MESSAGE_CONTENT,
  );
  if (newer === null) return;
  await waitForStoreChange(renderer.session.handle.store.subscribe, () => {
    const prompts = renderer.session.handle.store.getState().lastCopyPrompts;
    return (
      Object.hasOwn(prompts, actionId) &&
      sameDraftHostContent(prompts[actionId].content, content)
    );
  });
  expect(
    renderer.session.handle.store.getState().lastCopyPrompts[actionId]?.content,
  ).toEqual(content);
}

const recoveryRestartScenarios = [
  "restart after recovery save",
  "restart after recovery edit",
  "restart after recovery delete",
] as const;

type RecoveryRestartScenario = (typeof recoveryRestartScenarios)[number];

function isRecoveryRestartScenario(
  value: string,
): value is RecoveryRestartScenario {
  return recoveryRestartScenarios.some((scenario) => scenario === value);
}

const recoveryProjectionRaces = [
  "sibling pays during projection",
  "account changes during projection",
  "clear during projection",
  "claim write fails",
  ...recoveryRestartScenarios,
] as const;

type RecoveryProjectionRace = (typeof recoveryProjectionRaces)[number];

function isRecoveryProjectionRace(
  value: string,
): value is RecoveryProjectionRace {
  return recoveryProjectionRaces.some((race) => race === value);
}

async function changeRecoveryWriteAuthority({
  scenario,
  main,
  ledger,
  renderer,
  actionId,
  windowId,
}: {
  readonly scenario: RecoveryProjectionRace;
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly renderer: Renderer;
  readonly actionId: string;
  readonly windowId: string;
}): Promise<void> {
  switch (scenario) {
    case "sibling pays during projection":
      await payDisplacedInSibling(openRenderer, {
        main,
        ledger,
        renderer,
        actionId,
        windowId,
        holdNotice: true,
      });
      return;
    case "account changes during projection":
      main.setSignedIn("account-b", "b@example.test");
      expect(
        renderer.port.readDesktopDisplacedChatDrafts({
          accountId: "account-a",
          hostId: "host-a",
          ...address,
        }),
      ).toEqual([]);
      return;
    case "clear during projection":
      await main.service.clear({
        requestId: "clear-during-recovery-projection",
      });
      return;
    case "claim write fails":
      ledger.fs.failNext = "write";
      return;
    case "restart after recovery save":
    case "restart after recovery edit":
    case "restart after recovery delete":
      return;
  }
}

async function checkParkedRecoveryProjection({
  scenario,
  main,
  ledger,
  renderer,
  actionId,
  windowId,
  firstSnapshot,
  bridge,
  release,
}: {
  readonly scenario: RecoveryProjectionRace;
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly renderer: Renderer;
  readonly actionId: string;
  readonly windowId: string;
  readonly firstSnapshot: () => DesktopPerWindowSnapshot;
  readonly bridge: DesktopPerWindowProjectionBridge;
  readonly release: () => void;
}): Promise<void> {
  expect(firstSnapshot().landingDrafts).toEqual([]);
  expect(ledger.view().deliveries).toEqual([]);
  await changeRecoveryWriteAuthority({
    scenario,
    main,
    ledger,
    renderer,
    actionId,
    windowId,
  });
  release();
  await bridge.flush();
  if (isRecoveryRestartScenario(scenario)) {
    await checkRecoveryRestart({
      scenario,
      main,
      ledger,
      actionId,
      windowId,
      firstSnapshot,
      bridge,
    });
  } else {
    expect(firstSnapshot().landingDrafts).toEqual([]);
    if (scenario === "account changes during projection") {
      const replacement = await openRenderer(main, ledger, windowId);
      const incoming = await import("@/stores/home/landing-draft-store");
      incoming.applyLandingDraftDesktopProjection(firstSnapshot());
      expect(incoming.useLandingDraftStore.getState().drafts).toEqual([]);
      expect(
        replacement.port.readDesktopDisplacedChatDrafts({
          accountId: "account-a",
          hostId: "host-a",
          ...address,
        }),
      ).toEqual([]);
    }
    if (scenario === "claim write fails")
      expect(
        renderer.port.readDesktopDisplacedChatDrafts({
          accountId: "account-a",
          hostId: "host-a",
          ...address,
        }),
      ).toMatchObject([{ actionId }]);
  }
}

async function checkRecoveryRestart({
  scenario,
  main,
  ledger,
  actionId,
  windowId,
  firstSnapshot,
  bridge,
}: {
  readonly scenario: RecoveryRestartScenario;
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly actionId: string;
  readonly windowId: string;
  readonly firstSnapshot: () => DesktopPerWindowSnapshot;
  readonly bridge: DesktopPerWindowProjectionBridge;
}): Promise<void> {
  const saved = firstSnapshot().landingDrafts.at(0);
  if (saved === undefined) throw new Error("expected the saved recovery");
  expect(JSON.stringify(saved.content)).toContain("fix the login bug");
  expect(ledger.view().deliveries).toEqual([]);
  const originalFile = join(main.directory, "landing-sends.json");
  expect(await readFile(originalFile, "utf8")).toContain('"recoveryWrite"');
  const write = ledger.fs.writeFile.bind(ledger.fs);
  const refuseSettlement = vi
    .spyOn(ledger.fs, "writeFile")
    .mockImplementation((path, data) => {
      if (data.includes('"returned":"saved"'))
        throw Object.assign(new Error("cannot persist recovery settlement"), {
          code: "EACCES",
        });
      write(path, data);
    });
  harness.cleanup.push(() => refuseSettlement.mockRestore());

  const landing = await import("@/stores/home/landing-draft-store");
  landing.applyLandingDraftDesktopProjection(firstSnapshot());
  const newer = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "edited recovery" }],
      },
    ],
  };
  if (scenario === "restart after recovery edit")
    landing.useLandingDraftStore
      .getState()
      .setDraftContent(saved.id, newer, null);
  if (scenario === "restart after recovery delete")
    landing.useLandingDraftStore.getState().deleteDraft(saved.id);
  await bridge.flush();
  expect(await readFile(originalFile, "utf8")).toContain('"recoveryWrite"');

  const { restarted, reopened } = await restartImageLedger(
    harness,
    main,
    ledger,
  );
  const replacement = await openRenderer(restarted, reopened, "w5");
  const rows = reopened.openWindow(windowId).firstSnapshot().landingDrafts;
  if (scenario === "restart after recovery delete") {
    expect(rows).toEqual([]);
    expect(reopened.store.retiredState(saved.id)).toBe("retired");
  } else {
    expect(rows.map(({ id, content }) => ({ id, content }))).toEqual([
      {
        id: saved.id,
        content:
          scenario === "restart after recovery edit" ? newer : saved.content,
      },
    ]);
  }
  expect(
    replacement.session.handle.store.getState().lastCopyPrompts[actionId],
  ).toBeUndefined();
  expect(reopened.view().deliveries.filter(({ taken }) => taken)).toHaveLength(
    1,
  );
}

const appliedRecoveryMutations = [
  "edit applied recovery",
  "delete applied recovery",
  "edit applied recovery while ledger is held",
  "delete applied recovery while ledger is held",
] as const;
type AppliedRecoveryMutation = (typeof appliedRecoveryMutations)[number];
function isAppliedRecoveryMutation(
  value: string,
): value is AppliedRecoveryMutation {
  return appliedRecoveryMutations.some((mutation) => mutation === value);
}

const lostRecoveryTransitions = [
  "move after lost recovery confirmation",
  "send after lost recovery confirmation",
  "move while recovery ledger is held",
  "send while recovery ledger is held",
] as const;
type LostRecoveryTransition = (typeof lostRecoveryTransitions)[number];
function isLostRecoveryTransition(
  value: string,
): value is LostRecoveryTransition {
  return lostRecoveryTransitions.some((transition) => transition === value);
}

const partialRecoveryScenarios = [
  ...appliedRecoveryMutations,
  ...lostRecoveryTransitions,
  "clear with unwritten recovery confirmation",
  "sidecar",
  "recover image",
  "recover image after edit",
  "recover image with pending edit",
  "recover image with coalesced edit",
  "recover image then newer host body",
  "account recovery proof across B",
] as const;
type PartialRecoveryScenario = (typeof partialRecoveryScenarios)[number];

function isPartialRecoveryScenario(
  value: string,
): value is PartialRecoveryScenario {
  return partialRecoveryScenarios.some((scenario) => scenario === value);
}

const recoveryPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]);
const recoveryImageHash = createHash("sha256")
  .update(recoveryPng)
  .digest("hex");
const recoveryWithImage: JsonContent = {
  ...MESSAGE_CONTENT,
  content: [
    ...(MESSAGE_CONTENT.content ?? []),
    {
      type: "paragraph",
      content: [
        {
          type: "imageAttachment",
          attrs: {
            id: "recoverable-attachment",
            hash: recoveryImageHash,
            fileName: "recovery.png",
            mimeType: "image/png",
            size: recoveryPng.length,
          },
        },
      ],
    },
  ],
};

async function mockRecoveryImage(bytes: ImageBytes | null): Promise<void> {
  const resolver = await import("@/lib/drafts/resolve-draft-image-bytes");
  const mocked = vi
    .spyOn(resolver, "resolveDraftImageBytes")
    .mockResolvedValue(bytes);
  harness.cleanup.push(() => mocked.mockRestore());
}

const heldOwnerEdit = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "owner text kept" }] },
  ],
};

const accountLandingWindowSchema = z
  .object({
    landingDrafts: z
      .array(z.object({ id: z.string(), content: z.unknown() }).loose())
      .optional(),
  })
  .loose();
const accountLandingDiskSchema = z
  .object({
    windows: z.partialRecord(z.string(), accountLandingWindowSchema).optional(),
    landingRecoveryWrites: z.array(z.string()).optional(),
    landingByAccount: z
      .record(
        z.string(),
        z
          .object({
            windows: z.record(z.string(), accountLandingWindowSchema),
          })
          .loose(),
      )
      .optional(),
  })
  .loose();

function verifiedAccountSnapshot(
  accountId: string,
): VerifiedDesktopAuthSessionSnapshot {
  return {
    status: "signed-in",
    token: `synthetic-token-${accountId}`,
    profile: {
      userId: accountId,
      userName: `Synthetic ${accountId}`,
      email: `synthetic-${accountId}`,
    },
    credentialVersion: 1,
    verified: true,
  };
}

function currentLandingWriteAdmission(main: DesktopStateTestMain): number {
  const admission = main.admissions.current();
  return admission.writeAdmissionId ?? admission.admissionId;
}

async function bindRecoveryWindow(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  windowId: string,
  accountId: string,
): Promise<void> {
  const admission = main.admissions.current();
  expect(admission.accountId).toBe(accountId);
  expect(main.admissions.isVerified(accountId)).toBe(true);
  expect(
    main.admissions.bind(
      windowId,
      admission.admissionId,
      accountId,
      admission.clearRevision ?? 0,
    ),
  ).toBe(true);
  expect(
    await ledger.windows.bindLandingAccount(
      windowId,
      accountId,
      admission.admissionId,
    ),
  ).toBe(true);
}

async function attachAccountAwareImageLedger(
  harness: RecoveryHarness,
  directory: string,
  session: DesktopStateTestAuthSession,
  clock: ManualSendsClock,
): Promise<{
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
}> {
  const main = await DesktopStateTestMain.createIn(
    directory,
    session,
    nodeDesktopStateFs,
  );
  harness.preferences = main;
  const ledger = await LandingSendsTestMain.attachWithDraftAccountAndWindows(
    [main.service, directory, clock, session],
    (windows) => windows.followAccounts(main.admissions),
  );
  harness.retirements = ledger;
  main.attachSavedLandingWindows(ledger.windows, ledger.disk);
  return { main, ledger };
}

async function openVerifiedChatWithMainAuth(harness: RecoveryHarness): Promise<{
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly renderer: Renderer;
}> {
  window.localStorage.clear();
  const session = new DesktopStateTestAuthSession();
  session.set(verifiedAccountSnapshot("account-a"));
  const main = await DesktopStateTestMain.createWithSession(session);
  harness.preferences = main;
  const ledger = await LandingSendsTestMain.attachWithDraftAccountAndWindows(
    [main.service, main.directory, new ManualSendsClock(), session],
    (windows) => windows.followAccounts(main.admissions),
  );
  harness.retirements = ledger;
  main.attachSavedLandingWindows(ledger.windows, ledger.disk);
  await bindRecoveryWindow(main, ledger, "w1", "account-a");
  const renderer = await openRenderer(main, ledger, "w1");
  return { main, ledger, renderer };
}

async function restartAccountAwareImageLedger(
  harness: RecoveryHarness,
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  accountId: string | null,
): Promise<{
  readonly restarted: DesktopStateTestMain;
  readonly reopened: LandingSendsTestMain;
  readonly session: DesktopStateTestAuthSession;
  readonly scheduledRetryCount: () => number;
}> {
  await ledger.close();
  await main.quit();
  const session = new DesktopStateTestAuthSession();
  if (accountId !== null) session.set(verifiedAccountSnapshot(accountId));
  const clock = new ManualSendsClock();
  const scheduled = vi.spyOn(clock, "schedule");
  harness.cleanup.push(() => scheduled.mockRestore());
  const { main: restarted, ledger: reopened } =
    await attachAccountAwareImageLedger(
      harness,
      main.directory,
      session,
      clock,
    );
  if (accountId !== null)
    await bindRecoveryWindow(restarted, reopened, "w1", accountId);
  await reopened.disk.flush();
  return {
    restarted,
    reopened,
    session,
    scheduledRetryCount: () => scheduled.mock.calls.length,
  };
}

async function readAccountOwnedRecovery(
  main: DesktopStateTestMain,
  draftId: string,
): Promise<{
  readonly content: unknown;
  readonly receipts: readonly string[];
}> {
  const raw = await readFile(
    join(main.directory, "desktop-windows.json"),
    "utf8",
  );
  const decoded: unknown = JSON.parse(raw);
  const payload = accountLandingDiskSchema.parse(decoded);
  const owner = credentialAccountHash("account-a");
  const rows =
    payload.landingByAccount?.[owner]?.windows.w1?.landingDrafts ?? [];
  const saved = rows.find((row) => row.id === draftId);
  if (saved === undefined)
    throw new Error("expected the durable A recovery row");
  const rootRows = payload.windows?.w1?.landingDrafts ?? [];
  expect(rootRows.some((row) => row.id === draftId)).toBe(false);
  return {
    content: saved.content,
    receipts: payload.landingRecoveryWrites ?? [],
  };
}

async function checkRecoveryProofAcrossAccountSwitch({
  owner,
  main,
  ledger,
  draftId,
  windowId,
  partialFingerprint,
}: {
  readonly owner: MountedRecoveryOwner;
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly draftId: string;
  readonly windowId: string;
  readonly partialFingerprint: string;
}): Promise<void> {
  const held = owner.window.firstSnapshot();
  const full = held.landingDrafts.find(({ id }) => id === draftId);
  const offer = held.landingRecoveryUpgrades?.[draftId];
  if (full === undefined || offer === undefined)
    throw new Error("expected A's full recovery offer");
  // The handoff assigns a fresh attachment ID and appends its explanation.
  expect(full.content).toMatchObject({
    type: "doc",
    content: [
      ...(MESSAGE_CONTENT.content ?? []),
      {
        type: "paragraph",
        content: [
          { type: "imageAttachment", attrs: { hash: recoveryImageHash } },
        ],
      },
      { type: "paragraph" },
    ],
  });
  expect(partialFingerprint).toBe(offer.previousFingerprint);
  expect(landingDraftContentFingerprint(full.content)).toBe(offer.fingerprint);
  const partialRow = owner.renderer.landingDrafts.useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === draftId);
  if (partialRow === undefined)
    throw new Error("expected the renderer's partial recovery row");
  expect(landingDraftContentFingerprint(partialRow.content)).toBe(
    partialFingerprint,
  );
  expect(ledger.store.issuedLandingRecoveryUpgrades(windowId)[draftId]).toEqual(
    offer,
  );
  expect(ledger.store.activeLandingRecoveryClaims()).toContain(offer.token);
  expect(ledger.view().deliveries).toEqual([]);

  await ledger.disk.flush();
  await ledger.service.flush();
  const durableOffer = await readAccountOwnedRecovery(main, draftId);
  expect(durableOffer.content).toEqual(full.content);
  expect(durableOffer.receipts).not.toContain(offer.token);
  const sendLedger = await readFile(
    join(main.directory, "landing-sends.json"),
    "utf8",
  );
  expect(sendLedger).toContain('"recoveryWrite"');
  expect(sendLedger).toContain(offer.token);

  const unbound = await restartAccountAwareImageLedger(
    harness,
    main,
    ledger,
    null,
  );
  const unboundWindow = unbound.reopened.openWindow(windowId);
  expect(unboundWindow.firstSnapshot().landingDrafts).toEqual([]);
  expect(unboundWindow.firstSnapshot().landingRecoveryUpgrades).toBeUndefined();
  expect(unbound.reopened.store.activeLandingRecoveryClaims()).toContain(
    offer.token,
  );
  expect(unbound.reopened.view().deliveries).toEqual([]);
  await unbound.reopened.disk.flush();
  await unbound.reopened.service.flush();
  const unboundRecovery = await readAccountOwnedRecovery(
    unbound.restarted,
    draftId,
  );
  expect(unboundRecovery.content).toEqual(full.content);
  expect(unboundRecovery.receipts).not.toContain(offer.token);
  expect(
    await readFile(
      join(unbound.restarted.directory, "landing-sends.json"),
      "utf8",
    ),
  ).toContain(offer.token);

  // The restarted main owns a fresh session; bind it to B before reading its
  // account projection. The source renderer remains unmounted during this leg.
  const bSession = unbound.session;
  const scheduleCount = unbound.scheduledRetryCount();
  expect(scheduleCount).toBeLessThanOrEqual(1);
  bSession.set(verifiedAccountSnapshot("account-b"));
  await bindRecoveryWindow(
    unbound.restarted,
    unbound.reopened,
    windowId,
    "account-b",
  );
  const bWindow = unbound.reopened.openWindow(windowId);
  const bProjection = bWindow.firstSnapshot();
  expect(bProjection.landingDrafts.some(({ id }) => id === draftId)).toBe(
    false,
  );
  expect(bProjection.landingRecoveryUpgrades?.[draftId]).toBeUndefined();
  expect(bProjection.activeLandingDraftId).toBeNull();
  expect(bProjection.activeRoute ?? "").not.toContain(draftId);
  const bRecoveryCheck = bWindow.landingSends.call({
    kind: "check-recovery-draft",
    draftId,
    fingerprint: offer.fingerprint,
  });
  expect(bRecoveryCheck).toEqual({
    kind: "recovery-draft-checked",
    saved: false,
  });
  expect(unbound.reopened.store.activeLandingRecoveryClaims()).toContain(
    offer.token,
  );
  await unbound.reopened.disk.flush();
  await unbound.reopened.service.flush();
  const bSendLedger = await readFile(
    join(unbound.restarted.directory, "landing-sends.json"),
    "utf8",
  );
  expect(bSendLedger).toContain('"recoveryWrite"');
  expect(bSendLedger).toContain(offer.token);
  expect(
    (await readAccountOwnedRecovery(unbound.restarted, draftId)).content,
  ).toEqual(full.content);
  expect(
    unbound.reopened.openWindow(windowId).firstSnapshot().landingDrafts,
  ).toEqual([]);
  // Drain a possible startup retry while B is still bound. A parked offer
  // must not schedule another check to wait for A.
  unbound.reopened.clock.advance(30_000);
  expect(unbound.scheduledRetryCount()).toBe(scheduleCount);
  const clockTime = unbound.reopened.clock.now();

  bSession.set(verifiedAccountSnapshot("account-a"));
  const accountChanges: PerWindowStateChange[] = [];
  const captureAccountChange = (change: PerWindowStateChange): void => {
    if (change.windowId === windowId) accountChanges.push(change);
  };
  unbound.reopened.windows.on("change", captureAccountChange);
  try {
    await bindRecoveryWindow(
      unbound.restarted,
      unbound.reopened,
      windowId,
      "account-a",
    );
  } finally {
    unbound.reopened.windows.off("change", captureAccountChange);
  }
  const accountChange = accountChanges.find(
    ({ snapshot }) => snapshot.landingAccountChanged === true,
  );
  if (accountChange === undefined)
    throw new Error("expected A's tagged landing account-change projection");
  const aProjection = accountChange.snapshot;
  const aRenderer = await openRenderer(
    unbound.restarted,
    unbound.reopened,
    windowId,
  );
  const preferenceStorage = await import("@/lib/persist/preference-storage");
  const previousPreferenceTarget = preferenceStorage.boundAccountPreferences();
  preferenceStorage.bindAccountPreferences({
    accountId: "account-a",
    legacyEmail: null,
  });
  harness.cleanup.push(() =>
    preferenceStorage.bindAccountPreferences(previousPreferenceTarget),
  );
  await vi.waitFor(() =>
    expect(preferenceStorage.installedAccountPreferences()).toBe("account-a"),
  );
  const aWindow = unbound.reopened.openWindow(windowId);
  expect(aProjection.landingAccountChanged).toBe(true);
  expect(aProjection.landingDrafts.map(({ id }) => id)).toContain(draftId);
  expect(
    aProjection.landingDrafts.find(({ id }) => id === draftId)?.content,
  ).toEqual(full.content);
  expect(aProjection.landingRecoveryUpgrades?.[draftId]).toEqual(offer);
  const landing = aRenderer.landingDrafts;
  const { createDesktopPerWindowProjectionBridge } =
    await import("@/lib/windows/per-window-projection-debounce");
  const confirmations: Array<{
    readonly token: string;
    readonly admissionId: number | undefined;
  }> = [];
  const bridge = createDesktopPerWindowProjectionBridge({
    update: (patch) => {
      for (const edit of patch.landingDraftEdits ?? [])
        if (edit.kind === "confirm-recovery")
          confirmations.push({
            token: edit.token,
            admissionId: patch.landingAdmissionId,
          });
      return aWindow.updateWindowState(patch);
    },
  });
  landing.setLandingDraftDesktopProjectionBridge(bridge);
  aWindow.onSnapshot((snapshot) =>
    landing.applyLandingDraftDesktopProjection(snapshot),
  );
  harness.cleanup.push(() => bridge.dispose());
  expect(aProjection.landingAdmissionId).toBe(
    currentLandingWriteAdmission(unbound.restarted),
  );
  bridge.setLandingAdmission(null);
  landing.applyLandingDraftDesktopProjection(aProjection);
  bridge.setLandingAdmission(aProjection.landingAdmissionId ?? null);
  await vi.waitFor(() =>
    expect(confirmations).toContainEqual({
      token: offer.token,
      admissionId: aProjection.landingAdmissionId,
    }),
  );
  await bridge.flush();
  await unbound.reopened.disk.flush();
  await unbound.restarted.service.flush();

  expect(
    unbound.reopened.store.issuedLandingRecoveryUpgrades(windowId)[draftId],
  ).toBeUndefined();
  expect(unbound.reopened.store.activeLandingRecoveryClaims()).not.toContain(
    offer.token,
  );
  expect(
    unbound.reopened.disk.hasDurableLandingRecoveryWrite(offer.token),
  ).toBe(true);
  expect(
    (await readAccountOwnedRecovery(unbound.restarted, draftId)).receipts,
  ).toContain(offer.token);
  expect(
    await readFile(
      join(unbound.restarted.directory, "landing-sends.json"),
      "utf8",
    ),
  ).not.toContain(offer.token);
  expect(
    (await readAccountOwnedRecovery(unbound.restarted, draftId)).content,
  ).toEqual(full.content);
  expect(unbound.reopened.clock.now()).toBe(clockTime);
  expect(
    aRenderer.landingDrafts.useLandingDraftStore
      .getState()
      .drafts.find(({ id }) => id === draftId)?.content,
  ).toEqual(full.content);
}

async function confirmWithUnreadSendLedger({
  main,
  ledger,
  apply,
  token,
}: {
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly apply: () => Promise<unknown>;
  readonly token: string;
}): Promise<unknown> {
  const read = ledger.fs.readFile.bind(ledger.fs);
  const unavailable = vi
    .spyOn(ledger.fs, "readFile")
    .mockImplementation((path) => {
      if (isLandingSendsFile(path))
        throw Object.assign(new Error("send ledger is unreadable"), {
          code: "EACCES",
        });
      return read(path);
    });
  try {
    ledger.store.load();
    expect(ledger.store.retirementReady()).toBe(false);
    try {
      return await apply();
    } catch (error) {
      const disk = await readFile(
        join(main.directory, "desktop-windows.json"),
        "utf8",
      );
      expect(disk).toContain(JSON.stringify(token));
      expect(ledger.view().deliveries).toEqual([]);
      throw error;
    }
  } finally {
    unavailable.mockRestore();
    ledger.store.load();
    expect(ledger.store.retirementReady()).toBe(true);
    expect(ledger.view().deliveries.filter(({ taken }) => taken)).toHaveLength(
      1,
    );
  }
}

interface MountedRecoveryOwner {
  readonly renderer: Renderer;
  readonly window: { readonly firstSnapshot: () => DesktopPerWindowSnapshot };
  readonly runtime: DraftRuntime;
  readonly bridge: DesktopPerWindowProjectionBridge;
  readonly deleteDraft: (id: string) => void;
  readonly release: () => void;
  readonly confirmationSent: Promise<void>;
  readonly releaseConfirmation: () => void;
  readonly mutationSaved: Promise<void>;
  readonly clearLocal: () => Promise<void>;
  readonly flushBeforeMove: () => Promise<void>;
  readonly flushBeforeSend: () => Promise<void>;
  readonly retireRecoveredDraft: (draftId: string) => void;
}

async function mountRecoveryOwner({
  restarted,
  reopened,
  windowId,
  cropHash,
  scenario,
}: {
  readonly restarted: DesktopStateTestMain;
  readonly reopened: LandingSendsTestMain;
  readonly windowId: string;
  readonly cropHash: string;
  readonly scenario: PartialRecoveryScenario;
}): Promise<MountedRecoveryOwner> {
  const renderer = await openRenderer(restarted, reopened, windowId);
  const landing = renderer.landingDrafts;
  const {
    createDesktopPerWindowProjectionBridge,
    setActiveDesktopPerWindowProjectionBridge,
    flushActiveDesktopPerWindowProjection,
  } = await import("@/lib/windows/per-window-projection-debounce");
  const { clearAllPersistedStores } = await import("@/lib/persist/wipe");
  const { draftRuntimeRegistry } =
    await import("@/stores/home/draft-runtime-registry");
  const window = reopened.openWindow(windowId);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const confirmationSent = Promise.withResolvers<void>();
  const releaseConfirmation = Promise.withResolvers<void>();
  const mutationSaved = Promise.withResolvers<void>();
  let loseConfirmation = isLostRecoveryTransition(scenario);
  const holdLedgerForConfirmation =
    scenario === "move while recovery ledger is held" ||
    scenario === "send while recovery ledger is held";
  const holdLedgerForMutation =
    scenario === "edit applied recovery while ledger is held" ||
    scenario === "delete applied recovery while ledger is held";
  const parkConfirmation = isAppliedRecoveryMutation(scenario);
  harness.cleanup.push(() => {
    release.resolve();
    releaseConfirmation.resolve();
  });
  const bridge = createDesktopPerWindowProjectionBridge({
    update: async (patch) => {
      const edits = patch.landingDraftEdits ?? [];
      if (edits.some(({ kind }) => kind === "set")) {
        entered.resolve();
        await release.promise;
      }
      const recovery = edits.find(({ kind }) => kind === "confirm-recovery");
      const token: unknown =
        recovery !== undefined && "token" in recovery ? recovery.token : null;
      const appliedMutation =
        parkConfirmation &&
        edits.some(({ kind }) => kind === "set" || kind === "remove");
      if (edits.length === 1 && typeof token === "string") {
        confirmationSent.resolve();
        if (loseConfirmation) {
          loseConfirmation = false;
          if (holdLedgerForConfirmation)
            return confirmWithUnreadSendLedger({
              main: restarted,
              ledger: reopened,
              token,
              apply: () => window.updateWindowState(patch),
            });
          throw new Error("recovery confirmation did not reach main");
        }
        if (parkConfirmation) await releaseConfirmation.promise;
      }
      try {
        if (appliedMutation && holdLedgerForMutation) {
          if (typeof token !== "string")
            throw new Error("expected the owner's recovery confirmation");
          return await confirmWithUnreadSendLedger({
            main: restarted,
            ledger: reopened,
            token,
            apply: () => window.updateWindowState(patch),
          });
        }
        return await window.updateWindowState(patch);
      } finally {
        if (appliedMutation) mutationSaved.resolve();
      }
    },
  });
  setActiveDesktopPerWindowProjectionBridge(bridge);
  harness.cleanup.push(() => {
    setActiveDesktopPerWindowProjectionBridge(null);
    bridge.dispose();
  });
  const ownerProjection = window.firstSnapshot();
  if (scenario === "account recovery proof across B") {
    expect(ownerProjection.landingAdmissionId).toBe(
      currentLandingWriteAdmission(restarted),
    );
    bridge.setLandingAdmission(ownerProjection.landingAdmissionId ?? null);
  }
  landing.setLandingDraftDesktopProjectionBridge(bridge);
  landing.applyLandingDraftDesktopProjection(ownerProjection);
  window.onSnapshot((snapshot) =>
    landing.applyLandingDraftDesktopProjection(snapshot),
  );
  const draft = window.firstSnapshot().landingDrafts.at(0);
  if (draft === undefined) throw new Error("expected the owner draft");
  const runtime = draftRuntimeRegistry.attach(draft.id);
  if (runtime === null) throw new Error("expected the owner runtime");
  if (
    scenario === "recover image with pending edit" ||
    scenario === "recover image with coalesced edit"
  ) {
    runtime.setSnapshot(heldOwnerEdit, null);
    runtime.flush();
    await entered.promise;
  }
  if (scenario === "recover image with coalesced edit") {
    const set = reopened.disk.setWindowSnapshots.bind(reopened.disk);
    const observe = vi
      .spyOn(reopened.disk, "setWindowSnapshots")
      .mockImplementation((entries, lineage, publication) => {
        const write = set(entries, lineage, publication);
        if (JSON.stringify(entries[windowId]?.landingDrafts).includes(cropHash))
          release.resolve();
        return write;
      });
    harness.cleanup.push(() => observe.mockRestore());
  }
  return {
    renderer,
    window,
    runtime,
    bridge,
    deleteDraft: (id) =>
      landing.useLandingDraftStore.getState().deleteDraft(id),
    release: release.resolve,
    confirmationSent: confirmationSent.promise,
    releaseConfirmation: releaseConfirmation.resolve,
    mutationSaved: mutationSaved.promise,
    clearLocal: () => clearAllPersistedStores({ hostClear: null }),
    flushBeforeMove: flushActiveDesktopPerWindowProjection,
    flushBeforeSend: landing.flushLandingDraftProjection,
    retireRecoveredDraft: (draftId) => {
      const answer = renderer.landingSends.call({
        kind: "retire-draft",
        draftId,
        clearRevision: 0,
        deleteTarget: null,
        hostDeleted: false,
        hostDelivered: true,
      });
      if (answer.kind !== "draft-retired")
        throw new Error("expected the recovered draft to be retired");
    },
  };
}

async function checkAppliedRecoveryMutation({
  scenario,
  owner,
  main,
  ledger,
  windowId,
  actionId,
  cropHash,
}: {
  readonly scenario: AppliedRecoveryMutation;
  readonly owner: MountedRecoveryOwner;
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly windowId: string;
  readonly actionId: string;
  readonly cropHash: string;
}): Promise<void> {
  const upgraded = owner.window.firstSnapshot().landingDrafts.at(0);
  if (upgraded === undefined) throw new Error("expected the upgraded draft");
  expect(JSON.stringify(owner.runtime.store.getState().content)).toContain(
    cropHash,
  );
  expect(ledger.view().deliveries).toEqual([]);
  owner.runtime.confirmRecoveryUpgrade(
    owner.runtime.store.getState().contentRevision,
  );
  await owner.confirmationSent;
  Reflect.set(globalThis, "runnerHost", { windows: { windowId } });
  const deleting =
    scenario === "delete applied recovery" ||
    scenario === "delete applied recovery while ledger is held";
  if (deleting) {
    owner.deleteDraft(upgraded.id);
  } else {
    owner.runtime.setSnapshot(heldOwnerEdit, null);
    owner.runtime.flush();
  }
  await owner.mutationSaved;
  expect(ledger.view().deliveries.filter(({ taken }) => taken)).toHaveLength(1);
  owner.releaseConfirmation();
  await owner.bridge.flush();

  const next = await restartImageLedger(harness, main, ledger);
  const saved = next.reopened
    .openWindow(windowId)
    .firstSnapshot().landingDrafts;
  if (deleting) {
    expect(saved).toEqual([]);
    expect(next.reopened.store.retiredState(upgraded.id)).toBe("retired");
  } else {
    expect(saved.map(({ content }) => content)).toEqual([heldOwnerEdit]);
  }
  const original = await openRenderer(next.restarted, next.reopened, "w5");
  expect(
    original.session.handle.store.getState().lastCopyPrompts[actionId],
  ).toBeUndefined();
  expect(
    next.reopened.view().deliveries.filter(({ taken }) => taken),
  ).toHaveLength(1);
}

async function checkRecoveryHostReplacement({
  owner,
  main,
  ledger,
  windowId,
}: {
  readonly owner: MountedRecoveryOwner;
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly windowId: string;
}): Promise<void> {
  const before = owner.window.firstSnapshot().landingDrafts.at(0);
  if (before === undefined) throw new Error("expected the recovered draft");
  expect(owner.runtime.hasPendingRecovery()).toBe(true);
  const issuedBeforeByDraft =
    ledger.store.issuedLandingRecoveryUpgrades(windowId);
  expect(Object.hasOwn(issuedBeforeByDraft, before.id)).toBe(true);
  const issuedBefore = issuedBeforeByDraft[before.id];
  expect(ledger.store.activeLandingRecoveryClaims()).toContain(
    issuedBefore.token,
  );

  const {
    acquireDraftMirrorSession,
    bindLandingAdoptionHost,
    releaseDraftMirrorSession,
    resetDraftMirrorCoordinatorForTests,
  } = owner.renderer.mirror;
  resetDraftMirrorCoordinatorForTests();
  bindLandingAdoptionHost("host-a");
  let listedDraft: DraftDocument | null = null;
  const rendererGenerationsBeforeB: {
    readonly generation: number;
    readonly syncedGeneration: number;
  }[] = [];
  const acknowledgedDocuments: Extract<DraftDocument, { kind: "landing" }>[] =
    [];
  const upserts: DraftWrite[] = [];
  const hostEntry = { ...mockLocalHostEntry, hostId: "host-a" };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => crypto.randomUUID(),
    handlers: {},
  });
  messenger.setHandlerAtVersion(
    "drafts.list",
    DRAFT_LIST_OPTIONS.callerVersion,
    () => ({
      drafts: listedDraft === null ? [] : [listedDraft],
      tombstones: [],
      snapshotSeq: listedDraft === null ? 0 : listedDraft.revision,
      scopeId: null,
    }),
  );
  messenger.setHandlerAtVersion(
    "drafts.upsert",
    RELEASED_DRAFT_UPSERT_OPTIONS.callerVersion,
    ({ draft }) => {
      upserts.push(draft);
      const rendererDraft = owner.renderer.landingDrafts.useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draft.draftId);
      if (rendererDraft !== undefined) {
        rendererGenerationsBeforeB.push({
          generation: rendererDraft.generation,
          syncedGeneration: rendererDraft.syncedGeneration,
        });
      }
      const echoed = draftDocumentSchema.parse({
        ...draft,
        revision: draft.revision + 1,
        ownerHostId: "host-a",
        origin: "own",
        adoption: { state: "adopted", hostId: "host-a" },
        publication: {
          status: "unpublished",
          lastPublishedAt: null,
          publishedRevision: null,
          halted: null,
        },
      });
      if (echoed.kind !== "landing")
        throw new Error("expected a landing recovery upsert");
      acknowledgedDocuments.push(echoed);
      listedDraft = echoed;
      return { draft: echoed };
    },
  );
  const hostClient = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) => (hostId === "host-a" ? hostEntry : null),
    messenger,
  });
  hostClient.setRequestContext(
    createRequestContextFixture({
      identity: {
        userId: "account-a",
        username: "account-a",
        providerHandle: null,
      },
      origin: "renderer",
    }),
  );
  const streamClient = fakeDraftStreamClient();
  const session = acquireDraftMirrorSession({
    hostId: "host-a",
    client: hostClient.createRequester(hostEntry),
    streamClient,
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  try {
    await session.refresh();
    const dirtyBeforeAck = rendererGenerationsBeforeB.at(0);
    if (dirtyBeforeAck === undefined)
      throw new Error("expected the renderer generation at B upsert");
    expect(dirtyBeforeAck.generation).toBeGreaterThan(
      dirtyBeforeAck.syncedGeneration,
    );
    const recoveryGeneration = dirtyBeforeAck.generation;
    await session.flush([before.id]);
    await owner.bridge.flush();
    const hostBDocument = acknowledgedDocuments.at(0);
    if (hostBDocument === undefined)
      throw new Error("expected the mirror host to acknowledge recovery B");
    const acknowledgedWrite = upserts.at(0);
    if (acknowledgedWrite === undefined || acknowledgedWrite.kind !== "landing")
      throw new Error("expected the recovery to reach drafts.upsert");
    expect(upserts).toHaveLength(1);
    expect(acknowledgedWrite.draftId).toBe(before.id);
    expect(acknowledgedWrite.portable.content).toEqual(
      owner.runtime.store.getState().content,
    );
    const acknowledgedRendererDraft =
      owner.renderer.landingDrafts.useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === before.id);
    if (acknowledgedRendererDraft === undefined)
      throw new Error("expected the renderer draft after its host ACK");
    expect(acknowledgedRendererDraft.generation).toBe(recoveryGeneration);
    expect(acknowledgedRendererDraft.syncedGeneration).toBe(recoveryGeneration);
    expect(owner.runtime.hasPendingRecovery()).toBe(true);
    const issuedAfterB =
      ledger.store.issuedLandingRecoveryUpgrades(windowId)[before.id];
    expect(issuedAfterB).toEqual(issuedBefore);
    expect(ledger.store.activeLandingRecoveryClaims()).toContain(
      issuedBefore.token,
    );

    const hostContent: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "newer host body C" }],
        },
      ],
    };
    listedDraft = {
      ...hostBDocument,
      revision: hostBDocument.revision + 1,
      lastTouchedAt: hostBDocument.lastTouchedAt + 1,
      portable: { ...hostBDocument.portable, content: hostContent },
    };
    await session.refresh();
    await owner.bridge.flush();

    expect(owner.runtime.store.getState().content).toEqual(hostContent);
    expect(owner.runtime.hasPendingRecovery()).toBe(false);
    expect(owner.window.firstSnapshot().landingDrafts[0]?.content).toEqual(
      hostContent,
    );
    expect(
      await readFile(join(main.directory, "desktop-windows.json"), "utf8"),
    ).toContain("newer host body C");

    expect(
      ledger.store.issuedLandingRecoveryUpgrades(windowId)[before.id],
    ).toEqual(issuedBefore);
    ledger.clock.advance(1_000);
    expect(
      ledger.store.issuedLandingRecoveryUpgrades(windowId)[before.id],
    ).toBeUndefined();
    expect(ledger.store.activeLandingRecoveryClaims()).not.toContain(
      issuedBefore.token,
    );
    const settledLedger = await readFile(
      join(main.directory, "landing-sends.json"),
      "utf8",
    );
    expect(settledLedger).not.toContain('"recoveryWrite"');
    expect(settledLedger).not.toContain('"returned":"saved"');

    const next = await restartImageLedger(harness, main, ledger);
    const reopened = next.reopened.openWindow(windowId).firstSnapshot();
    expect(reopened.landingDrafts[0]?.content).toEqual(hostContent);
  } finally {
    releaseDraftMirrorSession("host-a");
    hostClient.dispose();
    bindLandingAdoptionHost(null);
  }
}

async function checkLostRecoveryTransition({
  scenario,
  owner,
  main,
  ledger,
  windowId,
  actionId,
  cropHash,
}: {
  readonly scenario: LostRecoveryTransition;
  readonly owner: MountedRecoveryOwner;
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly windowId: string;
  readonly actionId: string;
  readonly cropHash: string;
}): Promise<void> {
  const recovered = owner.window.firstSnapshot().landingDrafts.at(0);
  if (recovered === undefined) throw new Error("expected the recovered draft");
  expect(JSON.stringify(owner.runtime.store.getState().content)).toContain(
    cropHash,
  );
  expect(ledger.view().deliveries).toEqual([]);
  owner.runtime.confirmRecoveryUpgrade(
    owner.runtime.store.getState().contentRevision,
  );
  await owner.confirmationSent;
  Reflect.set(globalThis, "runnerHost", { windows: { windowId } });

  const moving =
    scenario === "move after lost recovery confirmation" ||
    scenario === "move while recovery ledger is held";
  if (moving) {
    await owner.flushBeforeMove();
    ledger.openWindow("w6");
    const transfer = ledger.windows.moveLandingDraft(
      windowId,
      "w6",
      recovered.id,
    );
    if (transfer === null)
      throw new Error("expected the recovered draft to move");
    await transfer.accepted;
  } else {
    await owner.flushBeforeSend();
    owner.retireRecoveredDraft(recovered.id);
  }
  await ledger.disk.flush();
  expect(owner.window.firstSnapshot().landingDrafts).toEqual([]);
  const next = await restartImageLedger(harness, main, ledger);
  if (moving) {
    const moved = next.reopened.openWindow("w6").firstSnapshot().landingDrafts;
    expect(moved.map(({ id }) => id)).toEqual([recovered.id]);
    expect(JSON.stringify(moved)).toContain(cropHash);
  } else {
    expect(next.reopened.view().deliveries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          draftId: recovered.id,
          deleteTarget: null,
        }),
      ]),
    );
  }
  const original = await openRenderer(next.restarted, next.reopened, "w5");
  expect(
    original.session.handle.store.getState().lastCopyPrompts[actionId],
  ).toBeUndefined();
  if (!moving) {
    expect(next.reopened.store.retiredState(recovered.id)).toBe("retired");
    await original.mirror.applyIncomingDraftDocument({
      draftId: recovered.id,
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
      revision: 1,
      lastTouchedAt: 1,
      workspace: null,
      supersedes: null,
      ownerHostId: "host-a",
      origin: "own",
      adoption: { state: "adopted", hostId: "host-a" },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: MESSAGE_CONTENT,
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: true,
      },
    });
    expect(next.reopened.draftIds("w5")).not.toContain(recovered.id);
    expect(next.reopened.view().deliveries).toContainEqual(
      expect.objectContaining({
        draftId: recovered.id,
        deleteTarget: { hostId: "host-a", accountId: "account-a" },
      }),
    );
  }
  expect(
    next.reopened.view().deliveries.filter(({ taken }) => taken),
  ).toHaveLength(1);
}

async function checkClearWithUnwrittenConfirmation(
  owner: MountedRecoveryOwner,
  main: DesktopStateTestMain,
): Promise<void> {
  const disk = join(main.directory, "desktop-windows.json");
  const parked = join(main.directory, "desktop-windows-before-clear.json");
  await rename(disk, parked);
  await mkdir(disk);
  let parkedOnDisk = true;
  const restoreDisk = async (): Promise<void> => {
    await rmdir(disk);
    await rename(parked, disk);
  };
  try {
    owner.runtime.confirmRecoveryUpgrade(
      owner.runtime.store.getState().contentRevision,
    );
    await expect(owner.flushBeforeMove()).rejects.toThrow(/rename/);
    const generation = main.service.clearFence()?.generation ?? 0;
    const diskRestored = Promise.withResolvers<void>();
    const stop = main.service.onChange((change) => {
      if (change.kind !== "cleared") return;
      diskRestored.resolve();
    });
    try {
      const clear = owner.clearLocal();
      // The main Clear is already accepted when it emits this notice, even
      // if the failed window write still needs the next drain.
      const accepted = await Promise.race([
        diskRestored.promise.then(() => true),
        clear.then(() => false),
      ]);
      expect(accepted).toBe(true);
      await restoreDisk();
      parkedOnDisk = false;
      await clear;
      expect(main.service.clearFence()?.generation).toBeGreaterThan(generation);
    } finally {
      stop();
    }
  } finally {
    if (parkedOnDisk) await restoreDisk();
  }
}

async function checkSiblingPartialRecovery({
  scenario,
  main,
  ledger,
  windowId,
  actionId,
  cropHash,
}: {
  readonly scenario: PartialRecoveryScenario;
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly windowId: string;
  readonly actionId: string;
  readonly cropHash: string;
}): Promise<void> {
  const rows = ledger.openWindow(windowId).firstSnapshot().landingDrafts;
  expect(rows).toHaveLength(1);
  const accountRecoveryProof = scenario === "account recovery proof across B";
  let restarted: DesktopStateTestMain;
  let reopened: LandingSendsTestMain;
  if (accountRecoveryProof) {
    const restart = await restartAccountAwareImageLedger(
      harness,
      main,
      ledger,
      "account-a",
    );
    restarted = restart.restarted;
    reopened = restart.reopened;
  } else {
    const restart = await restartImageLedger(harness, main, ledger);
    restarted = restart.restarted;
    reopened = restart.reopened;
  }
  const owner = await mountRecoveryOwner({
    restarted,
    reopened,
    windowId,
    cropHash,
    scenario,
  });
  if (accountRecoveryProof) {
    await bindRecoveryWindow(restarted, reopened, "w4", "account-a");
    reopened.hold(windowId);
  }
  const sibling = await openRenderer(restarted, reopened, "w4");
  const source =
    sibling.session.handle.store.getState().lastCopyPrompts[actionId];
  if (scenario === "sidecar") {
    expect(source.browserAnnotations).toEqual([annotationRecord(cropHash)]);
  } else {
    expect(source.content).toEqual(recoveryWithImage);
    const { installFreshIndexedDb } =
      await import("@/lib/composer/__tests__/fake-idb");
    installFreshIndexedDb();
    await mockRecoveryImage(recoveryPng);
  }
  const landing = await import("@/stores/home/landing-draft-store");
  const { createDesktopPerWindowProjectionBridge } =
    await import("@/lib/windows/per-window-projection-debounce");
  const window = reopened.openWindow("w4");
  let offeredComplete = false;
  let completeCreateAdmissionId: number | undefined;
  const bridge = createDesktopPerWindowProjectionBridge({
    update: (patch) => {
      for (const edit of patch.landingDraftEdits ?? []) {
        if (
          edit.kind === "create" &&
          edit.recovery?.complete === true &&
          JSON.stringify(edit.draft.content).includes(cropHash)
        ) {
          offeredComplete = true;
          completeCreateAdmissionId = patch.landingAdmissionId;
        }
      }
      return window.updateWindowState(patch);
    },
  });
  const siblingProjection = window.firstSnapshot();
  if (accountRecoveryProof) {
    expect(siblingProjection.landingAdmissionId).toBe(
      currentLandingWriteAdmission(restarted),
    );
    bridge.setLandingAdmission(siblingProjection.landingAdmissionId ?? null);
  }
  harness.cleanup.push(() => bridge.dispose());
  landing.setLandingDraftDesktopProjectionBridge(bridge);
  landing.applyLandingDraftDesktopProjection(siblingProjection);
  const handoff = await import("@/lib/drafts/unrecorded-prompt-handoff");
  const build = vi.spyOn(handoff, "buildUnrecordedPromptHandoff");
  harness.cleanup.push(() => build.mockRestore());
  sibling.session.handle.dispose();
  expect(build).toHaveBeenCalledTimes(1);
  await Promise.all(
    build.mock.results.flatMap(({ type, value }) =>
      type === "return" ? [value] : [],
    ),
  );
  await bridge.flush();
  expect(offeredComplete).toBe(scenario !== "sidecar");
  if (accountRecoveryProof)
    expect(completeCreateAdmissionId).toBe(
      currentLandingWriteAdmission(restarted),
    );
  expect(window.firstSnapshot().landingDrafts).toEqual([]);
  const disk = join(restarted.directory, "desktop-windows.json");
  if (scenario === "recover image with pending edit") {
    expect(await readFile(disk, "utf8")).toContain(cropHash);
    expect(reopened.view().deliveries).toEqual([]);
  }
  if (scenario === "recover image with coalesced edit")
    expect(await readFile(disk, "utf8")).not.toContain(cropHash);
  if (accountRecoveryProof) {
    const partial = rows.at(0);
    if (partial === undefined)
      throw new Error("expected the account-owned partial recovery");
    const partialFingerprint = landingDraftContentFingerprint(partial.content);
    await checkRecoveryProofAcrossAccountSwitch({
      owner,
      main: restarted,
      ledger: reopened,
      draftId: partial.id,
      windowId,
      partialFingerprint,
    });
    return;
  }
  await finishSiblingPartialRecovery({
    scenario,
    owner,
    main: restarted,
    ledger: reopened,
    windowId,
    actionId,
    cropHash,
    rows,
  });
}

/** What the recovery owner's release leaves behind, by scenario. */
async function finishSiblingPartialRecovery({
  scenario,
  owner,
  main: restarted,
  ledger: reopened,
  windowId,
  actionId,
  cropHash,
  rows,
}: {
  readonly scenario: PartialRecoveryScenario;
  readonly owner: MountedRecoveryOwner;
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly windowId: string;
  readonly actionId: string;
  readonly cropHash: string;
  readonly rows: DesktopPerWindowSnapshot["landingDrafts"];
}): Promise<void> {
  owner.release();
  await owner.bridge.flush();
  if (scenario === "clear with unwritten recovery confirmation") {
    Reflect.set(globalThis, "runnerHost", { windows: { windowId } });
    await checkClearWithUnwrittenConfirmation(owner, restarted);
    return;
  }
  if (isLostRecoveryTransition(scenario)) {
    await checkLostRecoveryTransition({
      scenario,
      owner,
      main: restarted,
      ledger: reopened,
      windowId,
      actionId,
      cropHash,
    });
    return;
  }
  if (isAppliedRecoveryMutation(scenario)) {
    await checkAppliedRecoveryMutation({
      scenario,
      owner,
      main: restarted,
      ledger: reopened,
      windowId,
      actionId,
      cropHash,
    });
    return;
  }
  if (scenario === "recover image then newer host body") {
    await checkRecoveryHostReplacement({
      owner,
      main: restarted,
      ledger: reopened,
      windowId,
    });
    return;
  }
  const saved = owner.window.firstSnapshot().landingDrafts;
  if (scenario === "recover image") {
    expect(saved.map(({ id }) => id)).toEqual(rows.map(({ id }) => id));
    expect(JSON.stringify(saved)).toContain(cropHash);
    expect(JSON.stringify(owner.runtime.store.getState().content)).toContain(
      cropHash,
    );
    expect(reopened.view().deliveries).toEqual([]);
    owner.runtime.confirmRecoveryUpgrade(
      owner.runtime.store.getState().contentRevision,
    );
    await owner.bridge.flush();
    expect(
      reopened.view().deliveries.filter(({ taken }) => taken),
    ).toHaveLength(1);
    return;
  }
  if (
    scenario === "recover image with pending edit" ||
    scenario === "recover image with coalesced edit"
  ) {
    expect(saved.map(({ content }) => content)).toEqual([heldOwnerEdit]);
    expect(owner.runtime.store.getState().content).toEqual(heldOwnerEdit);
    const next = await restartImageLedger(harness, restarted, reopened);
    const original = await openRenderer(next.restarted, next.reopened, "w5");
    expect(
      original.session.handle.store.getState().lastCopyPrompts[actionId]
        ?.content,
    ).toEqual(recoveryWithImage);
  } else {
    expect(saved).toEqual(rows);
  }
  expect(reopened.store.chatDraftRootHashes().has(cropHash)).toBe(true);
  expect(reopened.view().deliveries).toEqual([]);
}

/** The person edits the recovered partial in place. */
async function editRecoveredPartial(
  firstSnapshot: () => DesktopPerWindowSnapshot,
  bridge: DesktopPerWindowProjectionBridge,
): Promise<void> {
  const landing = await import("@/stores/home/landing-draft-store");
  const snapshot = firstSnapshot();
  const draft = snapshot.landingDrafts.at(0);
  if (draft === undefined) throw new Error("expected the partial draft");
  landing.applyLandingDraftDesktopProjection(snapshot);
  landing.useLandingDraftStore.getState().setDraftContent(
    draft.id,
    {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "edited partial" }],
        },
      ],
    },
    null,
  );
  await bridge.flush();
  expect(JSON.stringify(firstSnapshot().landingDrafts)).toContain(
    "edited partial",
  );
}

async function checkDisplacedClose({
  scenario,
  main,
  ledger,
  renderer,
  actionId,
  cropHash,
  windowId,
}: {
  readonly scenario:
    | "clear"
    | PartialRecoveryScenario
    | "unread on close"
    | "sibling paid"
    | "sibling paid before notice"
    | RecoveryProjectionRace;
  readonly windowId: string;
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly renderer: Renderer;
  readonly actionId: string;
  readonly cropHash: string;
}): Promise<void> {
  const landing = await import("@/stores/home/landing-draft-store");
  const { createDesktopPerWindowProjectionBridge } =
    await import("@/lib/windows/per-window-projection-debounce");
  const handoff = await import("@/lib/drafts/unrecorded-prompt-handoff");
  const build = vi.spyOn(handoff, "buildUnrecordedPromptHandoff");
  harness.cleanup.push(() => build.mockRestore());
  if (scenario === "sibling paid" || scenario === "sibling paid before notice")
    await payDisplacedInSibling(openRenderer, {
      main,
      ledger,
      renderer,
      actionId,
      windowId,
      holdNotice: scenario === "sibling paid before notice",
    });
  const window = ledger.openWindow(windowId);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const createAdmissionIds: Array<number | undefined> = [];
  harness.cleanup.push(() => release.resolve());
  const bridge = createDesktopPerWindowProjectionBridge({
    update: async (patch) => {
      if (scenario === "account recovery proof across B")
        for (const edit of patch.landingDraftEdits ?? [])
          if (edit.kind === "create")
            createAdmissionIds.push(patch.landingAdmissionId);
      if (
        isRecoveryProjectionRace(scenario) &&
        patch.landingDraftEdits?.some(({ kind }) => kind === "create")
      ) {
        entered.resolve();
        await release.promise;
        const writing = window.updateWindowState(patch);
        if (isRecoveryRestartScenario(scenario)) ledger.fs.failNext = "write";
        return writing;
      }
      return window.updateWindowState(patch);
    },
  });
  const initialProjection = window.firstSnapshot();
  if (scenario === "account recovery proof across B") {
    expect(initialProjection.landingAdmissionId).toBe(
      currentLandingWriteAdmission(main),
    );
    bridge.setLandingAdmission(initialProjection.landingAdmissionId ?? null);
  }
  landing.setLandingDraftDesktopProjectionBridge(bridge);
  landing.applyLandingDraftDesktopProjection(initialProjection);
  harness.cleanup.push(() => bridge.dispose());
  if (scenario === "clear") {
    await main.service.clear({
      requestId: "clear-after-reading-displaced-return",
    });
  } else if (isPartialRecoveryScenario(scenario) && scenario !== "sidecar") {
    await mockRecoveryImage(null);
  }
  const file = join(main.directory, "landing-sends.json");
  const parked = join(main.directory, "landing-sends-parked-on-close.json");
  if (scenario === "unread on close") {
    await rename(file, parked);
    await rm(join(main.directory, "landing-sends-copy.json"));
    await mkdir(file);
    ledger.store.load();
    expect(
      renderer.session.handle.store.getState().lastCopyPrompts[actionId]
        ?.content,
    ).toEqual(MESSAGE_CONTENT);
  }
  renderer.session.handle.dispose();
  if (isRecoveryProjectionRace(scenario)) {
    await entered.promise;
    await checkParkedRecoveryProjection({
      scenario,
      main,
      ledger,
      renderer,
      actionId,
      windowId,
      firstSnapshot: window.firstSnapshot,
      bridge,
      release: release.resolve,
    });
    return;
  }
  await Promise.all(
    build.mock.results.flatMap(({ type, value }) =>
      type === "return" ? [value] : [],
    ),
  );
  await bridge.flush();
  if (scenario === "account recovery proof across B")
    expect(createAdmissionIds).toContain(currentLandingWriteAdmission(main));
  if (!isPartialRecoveryScenario(scenario)) {
    expect(build).not.toHaveBeenCalled();
    expect(window.firstSnapshot().landingDrafts).toEqual([]);
  } else {
    expect(JSON.stringify(window.firstSnapshot().landingDrafts)).toContain(
      "fix the login bug",
    );
    expect(ledger.store.chatDraftRootHashes().has(cropHash)).toBe(true);
    expect(ledger.view().deliveries).toEqual([]);
    if (scenario === "recover image after edit")
      await editRecoveredPartial(window.firstSnapshot, bridge);
    await checkSiblingPartialRecovery({
      scenario,
      main,
      ledger,
      windowId,
      actionId,
      cropHash,
    });
  }
  if (scenario === "unread on close") {
    await rmdir(file);
    await rename(parked, file);
    ledger.store.load();
    const reopened = await openRenderer(main, ledger, "w5");
    expect(
      reopened.session.handle.store.getState().lastCopyPrompts[actionId]
        ?.content,
    ).toEqual(MESSAGE_CONTENT);
    expect(ledger.view().deliveries).toEqual([]);
  }
}

function rejectTaskSend(renderer: Renderer, clientActionId: string): void {
  renderer.session.callbacks().onActionAck({
    ...base,
    kind: "actionAck",
    action: "send",
    status: "rejected",
    clientActionId,
    code: "INTERNAL",
    reason: "Refused",
    backgroundStopTaskIds: [],
    token: null,
  });
}

async function dispatchDraftForLateRefusal({
  main,
  renderer,
  content,
  isImage,
  cropHash,
  withSidecar,
}: {
  readonly main: DesktopStateTestMain;
  readonly renderer: Renderer;
  readonly content: JsonContent;
  readonly isImage: boolean;
  readonly cropHash: string;
  readonly withSidecar: boolean;
}) {
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, content, null);
  if (withSidecar)
    renderer.composer.useComposerDraftStore
      .getState()
      .addBrowserAnnotation(address, annotationRecord(cropHash));
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const messageId = isImage
    ? renderer.session.handle.store.getState().sendMessage({
        content,
        sender: { type: "user", userId: "account-a" },
        settings: PICKED_SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: {
          content,
          browserAnnotations: [],
          ...renderer.mirror.captureComposerDraftDeliveries(address, "host-a"),
        },
      })?.messageId
    : dispatchCaptured(renderer);
  const wire = renderer.session.sent.find((item) => item.kind === "send");
  if (wire?.kind !== "send") throw new Error("expected first account's Send");
  expect(wire.messageId).toBe(messageId);
  renderer.composer.detachComposerDraftAfterDispatch(address);
  await main.flush();

  return wire;
}

type LateRefusalScenario =
  | "empty slot"
  | "occupied slot"
  | "late ledger"
  | "clear"
  | "local clear"
  | "sibling paid"
  | "sibling paid before notice"
  | "unread on close"
  | PartialRecoveryScenario
  | RecoveryProjectionRace;

export function testLateRefusals(
  scenarios: readonly LateRefusalScenario[],
): void {
  it.each(scenarios)(
    "holds a late refusal for its originating account across a restart with %s",
    async (scenario) => {
      const { main, ledger, renderer } = await openChatWithMainAuth(harness);
      const isImage =
        isPartialRecoveryScenario(scenario) && scenario !== "sidecar";
      const content = isImage ? recoveryWithImage : MESSAGE_CONTENT;
      const cropHash = isImage ? recoveryImageHash : "a".repeat(64);
      const wire = await dispatchDraftForLateRefusal({
        main,
        renderer,
        content,
        isImage,
        cropHash,
        withSidecar: scenario === "sidecar",
      });

      const newer =
        scenario === "empty slot"
          ? null
          : {
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "newer draft" }],
                },
              ],
            };
      if (newer !== null) {
        renderer.composer.useComposerDraftStore
          .getState()
          .replaceDraft(address, newer, null);
        renderer.composer.recordComposerAuthoredEdit(address);
        await main.flush();
      }
      if (scenario === "local clear") {
        rejectTaskSend(renderer, wire.clientActionId);
        const state = renderer.session.handle.store.getState();
        state.stateFailedSendRestoration(wire.clientActionId);
        expect(
          renderer.session.handle.store.getState().lastCopyPrompts[
            wire.clientActionId
          ]?.content,
        ).toEqual(MESSAGE_CONTENT);
        await checkDisplacedClose({
          scenario: "clear",
          main,
          ledger,
          renderer,
          windowId: "w1",
          actionId: wire.clientActionId,
          cropHash,
        });
        return;
      }
      main.setSignedIn("account-b", "b@example.test");
      const replacement = await harness.openRenderer(main, ledger, "w2");
      const { useAuthStore } = await import("@/stores/auth/auth-store");
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "account-b", username: "tester-b" },
        profile: {
          userId: "account-b",
          userName: "tester-b",
          email: "b@example.test",
        },
      });
      // Task drafts are scoped per account: account-a's `newer` draft must not
      // appear while account-b is signed in, either before or after the refusal.
      const expectedDuringSwitch = {
        type: "doc",
        content: [{ type: "paragraph" }],
      };
      expect(
        replacement.composer.readComposerDraftSnapshot(address).content,
      ).toEqual(expectedDuringSwitch);
      rejectTaskSend(renderer, wire.clientActionId);
      await main.flush();
      expect(useAuthStore.getState().profile?.userId).toBe("account-b");
      expect(
        replacement.composer.readComposerDraftSnapshot(address).content,
      ).toEqual(expectedDuringSwitch);
      expect(
        replacement.session.handle.store.getState().lastCopyPrompts,
      ).toEqual({});
      expect(ledger.view().deliveries).toEqual([]);
      await ledger.close();
      await main.quit();
      const session = new DesktopStateTestAuthSession();
      const restarted = await DesktopStateTestMain.createIn(
        main.directory,
        session,
        nodeDesktopStateFs,
      );
      harness.preferences = restarted;
      restarted.setSignedIn("account-b", "b@example.test");
      const file = join(main.directory, "landing-sends.json");
      const parked = join(main.directory, "landing-sends-parked.json");
      if (scenario === "late ledger") {
        await rename(file, parked);
        await rm(join(main.directory, "landing-sends-copy.json"));
        await mkdir(file);
      }
      const reopened = await LandingSendsTestMain.attachWithDraftAccount(
        restarted.service,
        main.directory,
        new ManualSendsClock(),
        session,
      );
      harness.retirements = reopened;
      restarted.setSignedIn("account-a", "a@example.test");
      await restarted.flush();
      const original = await harness.openRenderer(restarted, reopened, "w3");
      if (scenario === "late ledger") {
        expect(
          original.session.handle.store.getState().lastCopyPrompts,
        ).toEqual({});
        await rmdir(file);
        await rename(parked, file);
        reopened.store.load();
      }
      await waitForLateRefusalRestoration(
        original,
        newer,
        wire.clientActionId,
        content,
      );
      if (newer !== null) {
        expect(reopened.view().deliveries).toEqual([]);
        if (
          scenario !== "empty slot" &&
          scenario !== "occupied slot" &&
          scenario !== "late ledger"
        )
          await checkDisplacedClose({
            scenario,
            main: restarted,
            ledger: reopened,
            renderer: original,
            windowId: "w3",
            actionId: wire.clientActionId,
            cropHash,
          });
      }
    },
  );
}

export function testAccountRecoveryProofAcrossB(): void {
  it("keeps A's full recovery offer until A's renderer confirms after B's cold mount", async () => {
    const { main, ledger, renderer } =
      await openVerifiedChatWithMainAuth(harness);
    const wire = await dispatchDraftForLateRefusal({
      main,
      renderer,
      content: recoveryWithImage,
      isImage: true,
      cropHash: recoveryImageHash,
      withSidecar: false,
    });
    const newer: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "newer authored draft" }],
        },
      ],
    };
    renderer.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, newer, null);
    renderer.composer.recordComposerAuthoredEdit(address);
    await main.flush();
    rejectTaskSend(renderer, wire.clientActionId);
    renderer.session.handle.store
      .getState()
      .stateFailedSendRestoration(wire.clientActionId);
    await main.flush();
    await waitForLateRefusalRestoration(
      renderer,
      newer,
      wire.clientActionId,
      recoveryWithImage,
    );
    await checkDisplacedClose({
      scenario: "account recovery proof across B",
      main,
      ledger,
      renderer,
      actionId: wire.clientActionId,
      cropHash: recoveryImageHash,
      windowId: "w1",
    });
  });
}
