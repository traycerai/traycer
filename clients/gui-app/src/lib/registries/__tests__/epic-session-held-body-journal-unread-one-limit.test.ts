/**
 * Device copy of a word that had arrived when the app closed, and a server
 * that cannot read its records for a while. The page opens after the five
 * seconds that kept edits may hold it closed, and the session is replaced
 * before the server can read again. The word then stands once: neither the end
 * of the five seconds nor the new session places it a second time.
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
  type World,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  RESTORE_HOLD_MS,
  WORDS,
  endProcess,
  installHeldBodyJournalSuiteHooks,
  nextName,
  suite,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { SESSION_RECORDS_ASK_AGAIN_MS } from "@/stores/epics/open-epic/runtime/session-records";

installHeldBodyJournalSuiteHooks();

async function showsOnce(world: World): Promise<void> {
  await waitFor(() => expect(world.rig.snapshot().shown).toEqual(line(WORDS)));
  await world.rig.drive();
  expect(world.rig.snapshot().shown).toEqual(line(WORDS));
}

it("doubles no word that had arrived when the session is replaced before the server can read its records again", async () => {
  const name = nextName();
  const first = await startWorld({ name, userId: FIRST_ACCOUNT });
  await first.rig.type(first.edits.append(0, WORDS));
  await waitFor(async () => expect(await journalKeys()).not.toEqual([]));
  first.rig.serversRecordWhatArrived("sent");
  const { sessionRecords } = first.rig.transportSpy;
  endProcess();

  let now = 1_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const timeouts = (suite.timeouts = captureTimeouts(
    [RESTORE_HOLD_MS, SESSION_RECORDS_ASK_AGAIN_MS],
    "open-epic/",
  ));
  const waiting: (() => void)[] = [];
  const answer = async () => {
    await waitFor(() => expect(waiting.length).toBeGreaterThan(0), {
      timeout: 5_000,
    });
    await act(async () => {
      for (const deliver of waiting.splice(0)) deliver();
      await Promise.resolve();
    });
  };
  const waitsToAskAgain = () =>
    waitFor(() =>
      expect(timeouts.pending(SESSION_RECORDS_ASK_AGAIN_MS)).toBeGreaterThan(0),
    );

  const opening = startWorld({
    name,
    userId: FIRST_ACCOUNT,
    startsOnPool: true,
    afterRestart: true,
    tapWorkerFatals: true,
    minors: {
      pool: ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR,
      computer: ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR,
    },
    unreadRecords: { askAgain: true, of: "all" },
    makeBody: (artifactId, _paragraphs, clientId) =>
      first.paragraphBodyDoc(artifactId, line(WORDS), clientId + 7777),
    sessionRecords,
    deliverSessionRecords: (deliver) => waiting.push(deliver),
  });
  await answer();
  // The page is still held for the word, or it opened with it already.
  await waitFor(() =>
    expect(
      timeouts.pending(SESSION_RECORDS_ASK_AGAIN_MS) > 0 ||
        timeouts.pending(RESTORE_HOLD_MS) === 0,
    ).toBe(true),
  );
  now += RESTORE_HOLD_MS;
  timeouts.fire(RESTORE_HOLD_MS);
  const world = await opening;
  await showsOnce(world);

  // The session ends, and the person's Retry builds the next one.
  const sessionsBefore = world.rig.transportSpy.sessions.length;
  const fatal = world.rig.workerFatals.at(-1);
  if (fatal === undefined) throw new Error("expected the window's worker");
  await act(async () => {
    fatal();
    await Promise.resolve();
  });
  act(() => world.retryTask());
  const documentArrives = await world.rig.replacementPoolOpens(sessionsBefore);
  waiting.length = 0;
  await documentArrives(line(WORDS), undefined);
  await answer();
  await waitsToAskAgain();
  await showsOnce(world);
  expect(await journalKeys()).not.toEqual([]);

  world.rig.computerReadsRecordsAgain();
  act(() => {
    timeouts.fire(SESSION_RECORDS_ASK_AGAIN_MS);
  });
  await answer();
  await waitFor(async () => expect(await journalKeys()).toEqual([]));
  await showsOnce(world);

  // No wait that is still open places it later either.
  act(() => {
    timeouts.fire(SESSION_RECORDS_ASK_AGAIN_MS);
    timeouts.fire(RESTORE_HOLD_MS);
  });
  await showsOnce(world);
}, 20_000);
