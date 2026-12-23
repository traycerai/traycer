import type { SelectionAuthoritySnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { SELECTION_AUTHORITY_CONTRACT_VERSION } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { expect, it } from "vitest";
import { landingStagingShown } from "../landing-staging-shown";
import { PerWindowState } from "../per-window-state";

const WINDOW = "window-a";
const DRAFT = "draft-1";
const PICKED = "host-picked";
const OWN = "host-own";

function authority(
  picked: SelectionAuthoritySnapshot["leases"][number],
): SelectionAuthoritySnapshot {
  return {
    contractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
    revision: 1,
    targetHostId: OWN,
    effectiveHostId: OWN,
    servingPeer: { kind: "computer", hostId: OWN },
    noPeerPresentation: null,
    leases: [{ hostId: OWN, status: "ready", dead: null }, picked],
  };
}

it("keeps a draft's folders on the picked computer while it is down, and on the one that then creates the task", async () => {
  const windows = new PerWindowState(null);
  await windows.update(WINDOW, {
    landingDrafts: [
      {
        id: DRAFT,
        content: { type: "doc", content: [{ type: "paragraph" }] },
        selection: null,
        lastTouchedAt: 1,
        settings: null,
        workspace: null,
        closed: false,
      },
    ],
    activeLandingDraftId: DRAFT,
  });
  let selection = authority({ hostId: PICKED, status: "ready", dead: null });
  const shown = landingStagingShown(
    windows,
    () => true,
    () => selection,
  );
  const pins = new Map([[`composer\u001f${WINDOW}`, PICKED]]);
  const shownHosts = (): readonly string[] =>
    [PICKED, OWN, "host-other"].filter((host) =>
      shown(`landing:${host}:${DRAFT}`, pins),
    );

  expect(shownHosts()).toEqual([PICKED]);
  selection = authority({
    hostId: PICKED,
    status: "dead",
    dead: { reason: "offline" },
  });
  expect(shownHosts()).toEqual([PICKED, OWN]);
});
