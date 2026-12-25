import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PressLegs, type WritePress } from "@/hooks/use-write-press";
import { deleteLandingDraftRow } from "@/lib/drafts/draft-inventory-actions";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  installHostDirectoryRows,
  plainHostEntry,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";

const MAC = "host-mac";
const SANDBOX = "host-sandbox";

function press(): WritePress {
  return {
    signIn: null,
    notice: { shows: () => false, hold: () => undefined },
    legs: new PressLegs(),
  };
}

function reset(): void {
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useWorkspaceFoldersStore.setState({ byHost: {} });
  draftRuntimeRegistry.resetForTesting();
  resetLandingDraftRetirementsForTests();
  resetHostDirectoryRows();
  window.localStorage.clear();
}

beforeEach(reset);
afterEach(reset);

describe("Undo of a deleted Start page draft", () => {
  it("brings back the sandbox the order moved it to and the folders set aside", () => {
    installHostDirectoryRows([
      plainHostEntry(MAC),
      sandboxHostEntry(SANDBOX, null),
    ]);
    const store = useLandingDraftStore.getState();
    const id = store.createDraft(null);
    store.addDraftResolvedFolders(id, [
      {
        path: "/work/repo",
        name: "repo",
        repoIdentifier: { owner: "traycerai", repo: "repo" },
        hostId: null,
      },
    ]);
    store.settleDraftPlacement(id, { hostId: SANDBOX, byRule: true });
    const listed = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === id);
    if (listed === undefined) throw new Error("expected a draft");
    expect(listed.keptWorkspace?.folders).toEqual(["/work/repo"]);

    const outcome = deleteLandingDraftRow(listed, null, null);
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    expect(outcome.undo(press())).toBe(true);

    const restored = useLandingDraftStore.getState().drafts.at(0);
    expect(restored?.ruleHostId).toBe(SANDBOX);
    expect(restored?.keptWorkspace?.folders).toEqual(["/work/repo"]);
  });
});
