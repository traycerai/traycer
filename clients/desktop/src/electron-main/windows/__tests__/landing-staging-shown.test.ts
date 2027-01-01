import type { SelectionAuthoritySnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { SELECTION_AUTHORITY_CONTRACT_VERSION } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { describe, expect, it } from "vitest";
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

describe("a draft the renderer's order placed while no computer serves", () => {
  const SANDBOX = "host-sandbox";
  const OTHER_WINDOW = "window-b";

  function noComputerServes(): SelectionAuthoritySnapshot {
    return {
      contractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      revision: 1,
      targetHostId: OWN,
      effectiveHostId: OWN,
      servingPeer: null,
      noPeerPresentation: null,
      leases: [{ hostId: OWN, status: "dead", dead: { reason: "offline" } }],
    };
  }

  function draft(ruleHostId: string | undefined) {
    return {
      id: DRAFT,
      content: { type: "doc", content: [{ type: "paragraph" }] },
      selection: null,
      lastTouchedAt: 1,
      settings: null,
      workspace: null,
      closed: false,
      ...(ruleHostId === undefined ? {} : { ruleHostId }),
    };
  }

  async function showing(
    byWindow: Readonly<Record<string, string | undefined>>,
    selection: SelectionAuthoritySnapshot,
  ) {
    const windows = new PerWindowState(null);
    for (const [windowId, ruleHostId] of Object.entries(byWindow)) {
      await windows.update(windowId, {
        landingDrafts: [draft(ruleHostId)],
        activeLandingDraftId: DRAFT,
      });
    }
    const shown = landingStagingShown(
      windows,
      () => true,
      () => selection,
    );
    return (host: string): boolean =>
      shown(`landing:${host}:${DRAFT}`, new Map());
  }

  it("keeps separate drafts on the computers each window held", async () => {
    const windows = new PerWindowState(null);
    for (const [windowId, heldComputerId] of [
      [WINDOW, PICKED],
      [OTHER_WINDOW, OWN],
    ] as const) {
      await windows.update(windowId, {
        landingDrafts: [{ ...draft(undefined), id: windowId, heldComputerId }],
        activeLandingDraftId: windowId,
      });
    }
    const shown = landingStagingShown(
      windows,
      () => true,
      () =>
        authority({
          hostId: PICKED,
          status: "dead",
          dead: { reason: "offline" },
        }),
    );
    expect(shown(`landing:${PICKED}:${WINDOW}`, new Map())).toBe(true);
    expect(shown(`landing:${OWN}:${WINDOW}`, new Map())).toBe(false);
    expect(shown(`landing:${OWN}:${OTHER_WINDOW}`, new Map())).toBe(true);
  });

  it("is shown on the host the order chose and no longer on the one it left", async () => {
    const shownOn = await showing({ [WINDOW]: SANDBOX }, noComputerServes());

    expect(shownOn(SANDBOX)).toBe(true);
    expect(shownOn(OWN)).toBe(false);
  });

  it("keeps the old host's staging while another window shows the draft there", async () => {
    const shownOn = await showing(
      { [WINDOW]: SANDBOX, [OTHER_WINDOW]: undefined },
      noComputerServes(),
    );

    expect(shownOn(SANDBOX)).toBe(true);
    expect(shownOn(OWN)).toBe(true);
  });

  it("follows the serving computer again once one serves", async () => {
    const shownOn = await showing(
      { [WINDOW]: SANDBOX },
      authority({
        hostId: PICKED,
        status: "ready",
        dead: null,
      }),
    );

    expect(shownOn(SANDBOX)).toBe(false);
    expect(shownOn(OWN)).toBe(true);
  });
});
