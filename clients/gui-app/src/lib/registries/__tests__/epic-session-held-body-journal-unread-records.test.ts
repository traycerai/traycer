/**
 * Device copy of words after a restart when the computer cannot read its
 * records and says asking again may help: the page opens without the edits
 * after five seconds, asks every two seconds, and places them at sixty seconds.
 */
import "@/lib/registries/__tests__/epic-session-focus-at-switch-test-support";
import { act, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR } from "@traycer/protocol/host/epic/artifact-subscribe";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";
import {
  FIRST_ACCOUNT,
  line,
  startWorld,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  RESTORE_HOLD_MS,
  WORDS,
  endProcess,
  installHeldBodyJournalSuiteHooks,
  nextName,
  suite,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { SESSION_RECORDS_WAIT_MS } from "@/stores/epics/open-epic/runtime/session-records";

installHeldBodyJournalSuiteHooks();

const ASK_AGAIN_MS = 2_000;
const REST_OF_WAIT_MS = SESSION_RECORDS_WAIT_MS - RESTORE_HOLD_MS;

it("after a restart, holds on unread ask-again and places the word at 60 s", async () => {
  const name = nextName();
  const first = await startWorld({ name, userId: FIRST_ACCOUNT });
  await first.rig.type(first.edits.append(0, WORDS));
  await waitFor(async () => expect(await journalKeys()).not.toEqual([]));
  endProcess();

  vi.spyOn(performance, "now").mockReturnValue(1_000);
  const timeouts = (suite.timeouts = captureTimeouts(
    [ASK_AGAIN_MS, RESTORE_HOLD_MS, REST_OF_WAIT_MS],
    "open-epic/",
  ));
  const waiting: (() => void)[] = [];
  let asked = 0;
  const answer = async () => {
    await act(async () => {
      for (const deliver of waiting.splice(0)) deliver();
      await Promise.resolve();
    });
  };

  const opening = startWorld({
    name,
    userId: FIRST_ACCOUNT,
    afterRestart: true,
    staysOnComputer: true,
    minors: { pool: 7, computer: ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR },
    unreadRecords: { askAgain: true, of: "all" },
    makeBody: (artifactId, paragraphs, clientId) =>
      first.paragraphBodyDoc(artifactId, paragraphs, clientId + 7777),
    deliverSessionRecords: (deliver) => {
      asked += 1;
      waiting.push(deliver);
    },
  });

  // First question during the 5 s restore hold answers unread (askAgain: true).
  await waitFor(() => expect(waiting.length).toBeGreaterThan(0), {
    timeout: 5_000,
  });
  await answer();
  await waitFor(() =>
    expect(timeouts.pending(ASK_AGAIN_MS)).toBeGreaterThan(0),
  );
  act(() => {
    timeouts.fire(ASK_AGAIN_MS);
  });
  await waitFor(() => expect(asked).toBeGreaterThanOrEqual(2));
  await answer();

  // At 5 s the page opens without the restored word.
  timeouts.fire(RESTORE_HOLD_MS);
  const world = await opening;
  await waitFor(() => expect(world.rig.snapshot().shown).toEqual(line()));

  // The late wait runs for the remaining 55 s, asking every 2 s.
  await waitFor(() =>
    expect(timeouts.pending(REST_OF_WAIT_MS)).toBeGreaterThan(0),
  );
  await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
  await answer();
  expect(world.rig.snapshot().shown).toEqual(line());

  await waitFor(() =>
    expect(timeouts.pending(ASK_AGAIN_MS)).toBeGreaterThan(0),
  );
  const beforeLatePause = asked;
  act(() => {
    timeouts.fire(ASK_AGAIN_MS);
  });
  await waitFor(() => expect(asked).toBe(beforeLatePause + 1));
  await answer();
  expect(world.rig.snapshot().shown).toEqual(line());

  // At 60 s total, the word is placed once.
  timeouts.fire(REST_OF_WAIT_MS);
  await waitFor(() => expect(world.rig.snapshot().shown).toEqual(line(WORDS)));
  await world.rig.drive();
  expect(world.rig.snapshot().shown).toEqual(line(WORDS));
  expect(timeouts.pending(ASK_AGAIN_MS)).toBe(0);
}, 20_000);

it("opens with the word placed at 5 s when no copy is on screen and the computer cannot read", async () => {
  const name = nextName();
  const waiting: (() => void)[] = [];
  let asked = 0;
  const answer = async () => {
    await act(async () => {
      for (const deliver of waiting.splice(0)) deliver();
      await Promise.resolve();
    });
  };
  const timeouts = (suite.timeouts = captureTimeouts(
    [ASK_AGAIN_MS, RESTORE_HOLD_MS, SESSION_RECORDS_WAIT_MS],
    "open-epic/store.ts",
  ));

  // Window A has the task open with its tile closed (no copy on screen).
  const closed = await startWorld({
    name,
    userId: FIRST_ACCOUNT,
    minors: { pool: 7, computer: ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR },
    unreadRecords: { askAgain: true, of: "all" },
    deliverSessionRecords: (deliver) => {
      asked += 1;
      waiting.push(deliver);
    },
  });
  closed.rig.closeTile();
  expect(closed.rig.snapshot().shown).toBeNull();

  // Window B types unconfirmed words and closes, handing them to Window A.
  const sender = await startWorld({ name, userId: FIRST_ACCOUNT });
  await sender.rig.type(sender.edits.append(0, WORDS));
  await waitFor(async () => expect(await journalKeys()).not.toEqual([]));
  sender.registry.releaseOpenEpicSession(sender.epicId);
  await closed.rig.drive();

  // The task moves to a 1.10 computer before the tile opens.
  await closed.rig.poolLeaves();
  await closed.rig.computerSeeds({ paragraphs: line(), position: 72 });

  // Window A opens the tile: no copy is on screen, so the 5 s open wait runs
  // and asks again every 2 s inside it before opening with the word placed.
  const opening = closed.rig.openTile();
  await waitFor(() => expect(waiting.length).toBeGreaterThan(0), {
    timeout: 5_000,
  });
  await answer();
  await waitFor(() =>
    expect(timeouts.pending(RESTORE_HOLD_MS)).toBeGreaterThan(0),
  );
  await waitFor(() =>
    expect(timeouts.pending(ASK_AGAIN_MS)).toBeGreaterThan(0),
  );
  expect(closed.rig.snapshot().shown).toBeNull();

  const beforePause = asked;
  act(() => {
    timeouts.fire(ASK_AGAIN_MS);
  });
  await waitFor(() => expect(asked).toBe(beforePause + 1));
  await answer();
  expect(closed.rig.snapshot().shown).toBeNull();

  // At 5 s the tile opens with the word placed.
  expect(timeouts.fire(RESTORE_HOLD_MS)).toBe(1);
  await opening;
  await waitFor(async () => {
    await closed.rig.drive();
    expect(closed.rig.snapshot().shown).toEqual(line(WORDS));
  });
  await closed.rig.answerCurrentServer();
  await waitFor(() => expect(closed.rig.computerSaved()).toEqual(line(WORDS)));
}, 20_000);
