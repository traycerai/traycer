import {
  onScreen,
  openDocumentOnFirstComputer,
  placeCaretBehind,
  resetTileRecord,
  told,
} from "./collab-tile-body-two-computers-support";
import { act, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useWaitRigHooks } from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  NOTHING_KEPT,
  type DocumentCopies,
  type FirstComputerKind,
  type TwoComputerRig,
} from "@/lib/registries/test-support/two-computer-document-rig";

const ENDINGS = [
  "the app loads the task again from nothing",
  "the app's worker for the task dies",
  "the computer's version falls below the minimum and it updates",
  "the computer's version falls below the minimum and another computer takes over",
  "the computer's identity rotates",
] as const;

const TYPES_ON = [
  ["waits for them before typing on", ""],
  ["types on before they are back", "xyz"],
] as const;

type ReplacementEnding = (typeof ENDINGS)[number];

function firstComputerForEnding(ending: ReplacementEnding): FirstComputerKind {
  if (ending === "the computer's identity rotates") return "another computer";
  if (ending.startsWith("the computer's version falls below"))
    return "this computer";
  return "not listed";
}

function caretAnchorOnScreen(): string {
  const current = onScreen();
  if (current?.includes("abc") === true) return "abc";
  if (current?.includes("ab") === true) return "ab";
  return "a";
}

function triggerReplacementEnding(
  rig: TwoComputerRig,
  ending: ReplacementEnding,
): void {
  if (ending === "the app's worker for the task dies") {
    rig.appWorkerDies();
    return;
  }
  if (ending === "the computer's identity rotates") {
    act(() => rig.firstComputerRotatesIdentity());
    return;
  }
  if (ending.startsWith("the computer's version falls below")) {
    act(() => rig.firstComputerVersionFallsBelowMinimum());
    return;
  }
  rig.appLoadsTaskAgain();
}

async function recoverAfterReplacementEnding(
  rig: TwoComputerRig,
  ending: ReplacementEnding,
): Promise<void> {
  if (ending === "the app's worker for the task dies") {
    await rig.personRetriesTask();
    await rig.firstComputerOpensTaskAgain();
    return;
  }
  if (ending === "the computer's identity rotates") {
    await rig.firstComputerOpensTaskAgain();
    return;
  }
  if (
    ending === "the computer's version falls below the minimum and it updates"
  ) {
    act(() => rig.firstComputerUpdatesToMinimum());
    await rig.flush();
    await rig.firstComputerOpensTaskAgain();
    return;
  }
  if (ending.endsWith("another computer takes over")) {
    await act(() => rig.firstComputerStops());
    await rig.flush();
    await rig.secondComputerOpensTask();
    return;
  }
  await rig.firstComputerServesTaskAgain();
}

async function waitForSavedAndRetired(
  rig: TwoComputerRig,
  targetComputer: "first" | "second",
  expected: string,
  save: () => Promise<number>,
): Promise<void> {
  const settleDeadline = Date.now() + 3000;
  while (Date.now() < settleDeadline) {
    await save();
    const kept = rig.kept();
    const clean =
      !kept.unsynced &&
      kept.keptSessions === 0 &&
      kept.keptAsSources === 0 &&
      kept.heldDocuments.length === 0;
    if (rig.holds(targetComputer)[0] === expected && clean) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** The rows of one kind of copies; each suite runs one kind, to stay within the time one test file may take. */
export function describeEditorReplaced(copies: DocumentCopies): void {
  describe(`typing in a document whose editor the app replaces, when the computers' copies of the document ${copies}`, () => {
    useWaitRigHooks();

    beforeEach(resetTileRecord);

    it("discards unanswered words when another account signs in", async () => {
      const { rig, tile } = await openDocumentOnFirstComputer(
        "another-account",
        "another computer",
        copies,
      );
      await told(rig, tile, async () => {
        await userEvent.keyboard("a");
        expect(
          await rig.firstComputerSaves(),
          "writes the first computer took",
        ).toBe(1);
        await userEvent.keyboard("b");
        await rig.flush();
        act(() => rig.anotherAccountSignsIn());
        await rig.flush();
        await rig.firstComputerOpensTaskAgain();
        await rig.firstComputerServesBody();
        await waitFor(() => expect(onScreen()).not.toBeNull());
        await rig.firstComputerSaves();
        expect(onScreen(), "the second account's document on screen").toBe(
          "publisheda words",
        );
        expect(rig.holds("first"), "the computer's copy").toEqual([
          "publisheda words",
        ]);
        expect(rig.kept(), "what the app still keeps of the task").toEqual(
          NOTHING_KEPT,
        );
      });
    }, 30_000);

    it("keeps the old session unmarked as a carry source when the computer changes owner", async () => {
      const { rig, tile } = await openDocumentOnFirstComputer(
        "another-owner",
        "another computer",
        copies,
      );
      await told(rig, tile, async () => {
        await userEvent.keyboard("a");
        expect(
          await rig.firstComputerSaves(),
          "writes the first computer took",
        ).toBe(1);
        await userEvent.keyboard("b");
        await rig.flush();
        act(() => rig.firstComputerChangesOwner());
        await rig.flush();
        await rig.firstComputerOpensTaskAgain();
        await rig.firstComputerServesBody();
        await waitFor(() => expect(onScreen()).not.toBeNull());
        await rig.firstComputerSaves();
        expect(rig.kept(), "what the app still keeps of the task").toEqual({
          unsynced: true,
          keptSessions: 1,
          keptAsSources: 0,
          heldDocuments: [],
        });
      });
    }, 30_000);

    it("keeps the old session unmarked as a carry source when the computer falls below the minimum version without its owner", async () => {
      const { rig, tile } = await openDocumentOnFirstComputer(
        "floor-no-owner",
        "this computer",
        copies,
      );
      await told(rig, tile, async () => {
        await userEvent.keyboard("a");
        expect(
          await rig.firstComputerSaves(),
          "writes the first computer took",
        ).toBe(1);
        await userEvent.keyboard("b");
        await rig.flush();
        act(() => rig.firstComputerVersionFallsBelowMinimumWithoutOwner());
        await rig.flush();
        expect(rig.presentation().kind, "presentation after drop").toBe(
          "failed",
        );
        act(() => rig.firstComputerUpdatesToMinimum());
        await rig.flush();
        await rig.firstComputerOpensTaskAgain();
        await rig.firstComputerServesBody();
        await waitFor(() => expect(onScreen()).not.toBeNull());
        await rig.firstComputerSaves();
        expect(rig.kept(), "what the app still keeps of the task").toEqual({
          unsynced: true,
          keptSessions: 1,
          keptAsSources: 0,
          heldDocuments: [],
        });
      });
    }, 30_000);

    it.each(
      ENDINGS.flatMap((ending) =>
        TYPES_ON.map(
          ([when, typedSince]) => [ending, when, typedSince] as const,
        ),
      ),
    )(
      "reads in the order typed when %s and the person %s",
      async (ending, _when, typedSince) => {
        const { rig, tile } = await openDocumentOnFirstComputer(
          `ending-${String(ending.length)}-${String(typedSince.length)}`,
          firstComputerForEnding(ending),
          copies,
        );
        await told(rig, tile, async () => {
          await userEvent.keyboard("a");
          expect(
            await rig.firstComputerSaves(),
            "writes the first computer took",
          ).toBe(1);
          await userEvent.keyboard("b");
          await rig.flush();
          tile.look("before");
          triggerReplacementEnding(rig, ending);
          await rig.flush();
          if (
            ending === "the app's worker for the task dies" ||
            ending.startsWith("the computer's version falls below")
          ) {
            expect(rig.presentation().kind, "presentation after trigger").toBe(
              "failed",
            );
          }
          tile.look("after");
          await userEvent.keyboard("c");
          await rig.flush();
          await recoverAfterReplacementEnding(rig, ending);
          tile.look("the computer has served the task again");
          await userEvent.keyboard("d");
          const movesToSecond = ending.endsWith("another computer takes over");
          if (movesToSecond) await rig.secondComputerServesBody();
          else await rig.firstComputerServesBody();
          await waitFor(() => expect(onScreen()).not.toBeNull());
          tile.look("the computer has served the document again");
          if (typedSince !== "") {
            placeCaretBehind(caretAnchorOnScreen());
            await userEvent.keyboard(typedSince);
          }
          const save = () =>
            movesToSecond
              ? rig.secondComputerSaves()
              : rig.firstComputerSaves();
          const deadline = Date.now() + 3000;
          while (Date.now() < deadline) {
            await save();
            if (onScreen()?.includes("ab") === true) break;
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          tile.look("after waiting for held letters");
          if (typedSince === "") placeCaretBehind(caretAnchorOnScreen());
          await userEvent.keyboard("!");
          const cEnteredEditor = tile.keys.includes("c:editor 1");
          const typed = `ab${cEnteredEditor ? "c" : ""}${typedSince}!`;
          const expected = `published${typed} words`;
          const targetComputer = movesToSecond ? "second" : "first";
          await waitForSavedAndRetired(rig, targetComputer, expected, save);
          tile.look("at the end");
          expect(onScreen(), "the document on screen").toBe(expected);
          expect(
            rig.holds(targetComputer),
            "the serving computer's copy",
          ).toEqual([expected]);
          expect(rig.kept(), "what the app still keeps of the task").toEqual(
            NOTHING_KEPT,
          );
        });
      },
      30_000,
    );

    it.each(TYPES_ON)(
      "reads in the order typed when the document is closed, another computer takes over, the document is opened again and the person %s",
      async (_when, typedSince) => {
        const { rig, tile, closeDocument, openDocument } =
          await openDocumentOnFirstComputer(
            `reopened-${String(typedSince.length)}`,
            "not listed",
            copies,
          );
        await told(rig, tile, async () => {
          await userEvent.keyboard("a");
          expect(
            await rig.firstComputerSaves(),
            "writes the first computer took",
          ).toBe(1);
          await userEvent.keyboard("b");
          await rig.flush();
          closeDocument();
          await rig.flush();
          await act(() => rig.firstComputerStops());
          await rig.flush();
          await rig.secondComputerOpensTask();
          openDocument();
          await rig.flush();
          tile.look("the document is opened again");
          await rig.secondComputerServesBody();
          await waitFor(() => expect(onScreen()).not.toBeNull());
          tile.look("the second computer has served the document");
          if (typedSince === "") {
            const deadline = Date.now() + 5000;
            while (Date.now() < deadline) {
              await rig.secondComputerSaves();
              if (onScreen()?.includes("ab") === true) break;
              await new Promise((resolve) => setTimeout(resolve, 25));
            }
            expect(onScreen()).toContain("ab");
            tile.look("the letters are back");
            placeCaretBehind("ab");
          } else {
            // The person sees their last letter missing and types where they
            // stopped.
            placeCaretBehind(onScreen()?.includes("ab") === true ? "ab" : "a");
            await userEvent.keyboard(typedSince);
            const deadline = Date.now() + 5000;
            while (Date.now() < deadline) {
              await rig.secondComputerSaves();
              if (onScreen()?.includes("ab") === true) break;
              await new Promise((resolve) => setTimeout(resolve, 25));
            }
            expect(onScreen()).toContain("ab");
            tile.look("the letters are back");
          }
          await userEvent.keyboard("!");
          await rig.secondComputerSaves();
          const typed = `ab${typedSince}!`;
          expect(onScreen(), "the document on screen").toBe(
            `published${typed} words`,
          );
          expect(rig.holds("second"), "the second computer's copy").toEqual([
            `published${typed} words`,
          ]);
          expect(rig.kept(), "what the app still keeps of the task").toEqual(
            NOTHING_KEPT,
          );
        });
      },
      30_000,
    );
  });
}
