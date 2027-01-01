import { strictRunSettingsOrNull } from "@/lib/drafts/draft-write-codec";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  flushLandingDraftProjection,
  resetLandingDraftsForTests,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { editorHandleForPrompt } from "./use-landing-composer-actions.fixture";
import { createAccountHost } from "@/lib/host/__tests__/account-host-fixtures";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { expect, it } from "vitest";
import { registerPersonalDraftComputers } from "@/lib/drafts/__tests__/draft-computers";
import {
  setupLandingAccountWindow,
  installAccountLandingSendsMain,
  landingHostDocument,
} from "./landing-account-window.fixture";
import {
  CHECKED_DRAFT_MANIFEST,
  checkedComputerDrafts,
  mirrorComputer,
} from "@/lib/drafts/__tests__/listing-draft-host";
import * as mirror from "@/lib/drafts/draft-mirror-coordinator";
import { setLandingPlacementHostReader } from "@/lib/drafts/draft-local-edits";

setupLandingAccountWindow();

it("keeps portable run settings when a desktop draft closes and reopens", async () => {
  const draftId = "desktop-portable-settings-reopen";
  const host = createAccountHost({});
  host.signIn("user-a");
  registerPersonalDraftComputers("user-a", [host.hostId]);
  const bound = await installAccountLandingSendsMain(true);
  setLandingPlacementHostReader(() => host.hostId);

  const settings = {
    harnessId: "claude",
    model: "claude-opus-4-7",
    permissionMode: "supervised",
    reasoningEffort: "high",
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
    ultracode: false,
  } as const;
  const content = editorHandleForPrompt("desktop reopen settings").getJSON();
  const base = landingHostDocument({
    draftId,
    ownerHostId: host.hostId,
    origin: "own",
    revision: 4,
    content,
  });
  const document = {
    ...base,
    portable: {
      ...base.portable,
      runSettings: strictRunSettingsOrNull(settings),
    },
  };
  expect(document.portable.runSettings).not.toBeNull();
  const computer = checkedComputerDrafts(host.hostId, "user-a");
  computer.rows.set(draftId, document);
  recordNegotiatedHostManifest(host.hostId, CHECKED_DRAFT_MANIFEST);
  const live = mirrorComputer(mirror, computer);
  try {
    await live.listed;
    await live.session.flush([draftId]);
    await live.session.drainWrites([draftId]);
    const beforeClose = computer.rows.get(draftId);
    expect(beforeClose?.revision).toBe(4);
    expect(beforeClose?.portable).toMatchObject({
      runSettings: strictRunSettingsOrNull(settings),
    });

    const store = useLandingDraftStore.getState;
    store().closeDraft(draftId);
    store().openDraft(draftId);
    await live.session.flush([draftId]);
    await live.session.drainWrites([draftId]);
    await live.session.refresh();

    expect(computer.rows.get(draftId)?.revision).toBeGreaterThan(4);
    expect(computer.rows.get(draftId)?.portable).toMatchObject({
      runSettings: strictRunSettingsOrNull(settings),
    });
  } finally {
    live.release();
    await flushLandingDraftProjection();
    await bound.close(true);
    draftRuntimeRegistry.resetForTesting();
    resetLandingDraftsForTests();
  }
});
