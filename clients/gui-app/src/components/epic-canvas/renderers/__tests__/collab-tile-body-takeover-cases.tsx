import {
  AT,
  onScreen,
  openDocumentOnFirstComputer,
  resetTileRecord,
  told,
} from "./collab-tile-body-two-computers-support";
import { act, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useWaitRigHooks } from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  type DocumentCopies,
  type TwoComputerRig,
} from "@/lib/registries/test-support/two-computer-document-rig";

const STOPS = [
  "at once",
  "after its connections broke",
  "and leaves the app's list of computers",
  "as the app's own computer, which leaves its list",
  "as the app's own computer, and the app sets its connections up anew",
] as const;

const FIRST_COMPUTER = {
  "at once": "not listed",
  "after its connections broke": "not listed",
  "and leaves the app's list of computers": "another computer",
  "as the app's own computer, which leaves its list": "this computer",
  "as the app's own computer, and the app sets its connections up anew":
    "this computer",
} as const;

/** The caret as an offset in the first paragraph's text, or null when it is not a caret there. */
function caretOffset(): number | null {
  const editor = document.querySelector<HTMLElement>("[data-artifact-editor]");
  const selection = window.getSelection();
  const text = editor?.querySelector("p")?.firstChild ?? null;
  if (editor === null || selection === null || text === null) return null;
  if (document.activeElement !== editor) return null;
  if (!selection.isCollapsed || selection.anchorNode !== text) return null;
  return selection.anchorOffset;
}

/**
 * The person types "a", which the first computer saves, and "b", which it is
 * sent and never saves. It stops, and "c" is typed before the second computer
 * has the task.
 */
async function typeWhileFirstComputerStops(
  rig: TwoComputerRig,
  stops: (typeof STOPS)[number],
): Promise<void> {
  await userEvent.keyboard("a");
  expect(await rig.firstComputerSaves(), "writes the first computer took").toBe(
    1,
  );
  expect(rig.holds("second"), "the second computer's copy").toEqual([
    "publisheda words",
  ]);
  if (stops === "after its connections broke") {
    rig.firstComputerLosesConnection();
    await rig.flush();
  }
  await userEvent.keyboard("b");
  await rig.flush();
  await act(() => rig.firstComputerStops());
  if (FIRST_COMPUTER[stops] !== "not listed") {
    act(() => rig.firstComputerLeavesList());
    await rig.flush();
  }
  if (stops.endsWith("sets its connections up anew")) {
    act(() => rig.appSetsUpConnectionsAnew());
    await rig.flush();
  }
  await userEvent.keyboard("c");
  await rig.flush();
}

/** The rows of one kind of copies; each suite runs one kind, to stay within the time one test file may take. */
export function describeTakeover(copies: DocumentCopies): void {
  describe(`typing in a document while another computer takes over the task, when the computers' copies of the document ${copies}`, () => {
    useWaitRigHooks();

    beforeEach(resetTileRecord);

    it.each(STOPS)(
      "keeps the document on screen and an editor under every key when the first computer stops %s",
      async (stops) => {
        const { rig, tile } = await openDocumentOnFirstComputer(
          `stays-${String(stops.length)}`,
          FIRST_COMPUTER[stops],
          copies,
        );
        await told(rig, tile, async () => {
          await typeWhileFirstComputerStops(rig, stops);
          await rig.secondComputerOpensTask();
          await userEvent.keyboard("d");
          await rig.secondComputerServesBody();
          await userEvent.keyboard("e");
          await rig.flush();
          expect(rig.servingHostId(), "serves the task").toBe("host-b");
          expect(
            tile.keys.filter((key) => key.endsWith("no editor")),
            "keys typed with no editor",
          ).toEqual([]);
          expect(
            tile.stood.filter((what) => !what.startsWith("editor")),
            "what stood in the document's place besides an editor",
          ).toEqual([]);
        });
      },
      30_000,
    );

    it.each(
      STOPS.flatMap((stops) => [
        [stops, "waits for them before typing on", ""] as const,
        [stops, "types on before they are back", "xyz"] as const,
      ]),
    )(
      "reads in the order typed when the first computer stops %s and the person %s",
      async (stops, _when, typedSince) => {
        const { rig, tile } = await openDocumentOnFirstComputer(
          `order-${String(stops.length)}-${String(typedSince.length)}`,
          FIRST_COMPUTER[stops],
          copies,
        );
        await told(rig, tile, async () => {
          await typeWhileFirstComputerStops(rig, stops);
          await rig.secondComputerOpensTask();
          await rig.secondComputerServesBody();
          await waitFor(() => expect(onScreen()).not.toBeNull());
          // The whole line: "published" has a "b" of its own.
          const restored = `publishedabc${typedSince} words`;
          if (typedSince === "")
            await waitFor(() => expect(onScreen()).toBe(restored));
          else await userEvent.keyboard(typedSince);
          await rig.secondComputerSaves();
          await waitFor(() => expect(onScreen()).toBe(restored));
          await userEvent.keyboard("!");
          await rig.secondComputerSaves();
          const typed = `abc${typedSince}!`;
          expect(onScreen(), "the document on screen").toBe(
            `published${typed} words`,
          );
          expect(caretOffset(), "the caret").toBe(AT + typed.length);
          expect(rig.holds("second"), "the second computer's copy").toEqual([
            `published${typed} words`,
          ]);
        });
      },
      30_000,
    );
  });
}
