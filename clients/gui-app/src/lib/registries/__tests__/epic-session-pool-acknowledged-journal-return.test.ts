/** A pool-acknowledged word survives process reload while the task changes host. */
import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  FIRST_ACCOUNT,
  line,
  startWorld,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  endProcess,
  installHeldBodyJournalSuiteHooks,
  nextName,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";

installHeldBodyJournalSuiteHooks();

const ACKNOWLEDGED = "poolword";

describe("pool acknowledged words on process reload", () => {
  it("returns on an independent computer history once, with no duplicate write", async () => {
    const name = nextName();
    const first = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      startsOnPool: true,
    });
    const pool = first.rig.transportSpy.sessions.at(0);
    if (pool === undefined || pool.state === null || pool.status === null)
      throw new Error("expected the pool session lanes");
    const body = pool.bodyLanes.find(
      (lane) => lane.artifactId === first.artifactId,
    );
    if (body === undefined) throw new Error("expected the pool body lane");
    body.callbacks.onConnectionStatus("reconnecting", null, null, null);
    pool.state.onConnectionStatus("reconnecting", null, null, null);
    pool.status.onConnectionStatus("reconnecting", null, null, null);
    expect(first.rig.poolDelivery()).toMatchObject({ inFlight: false });
    await first.rig.type(first.edits.append(0, ACKNOWLEDGED));
    await waitFor(async () =>
      expect((await journalKeys()).length).toBeGreaterThan(0),
    );
    endProcess();

    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      startsOnPool: true,
    });
    await second.rig.poolAnswers(undefined, undefined);
    await second.rig.poolLeaves();
    await second.rig.computerSeeds({
      paragraphs: line(),
      position: 72,
    });
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(ACKNOWLEDGED)),
    );
    await second.rig.drive();
    expect(second.rig.computerSaved()).toEqual(line());
    expect(second.rig.snapshot().computerWrites).toBe(0);
    await second.rig.computerEdits(
      (fragment) => {
        const paragraph = fragment.get(0);
        if (!(paragraph instanceof Y.XmlElement))
          throw new Error("expected the computer paragraph");
        const text = paragraph.get(0);
        if (!(text instanceof Y.XmlText))
          throw new Error("expected computer text");
        text.insert(text.length, ` ${ACKNOWLEDGED}`);
      },
      undefined,
      "now",
    );
    await second.rig.drive();
    expect(second.rig.computerSaved()).toEqual(line(ACKNOWLEDGED));
    expect(second.rig.snapshot().shown).toEqual(line(ACKNOWLEDGED));
    expect(second.rig.snapshot().poolWrites).toBe(1);
    expect(second.rig.snapshot().computerWrites).toBe(0);
  }, 20_000);
});
