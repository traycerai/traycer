/**
 * A document stream refused as stale, through the real worker: when the task's
 * status stream is asked again, and what a lasting refusal costs.
 */
import "@vitest/web-worker";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  EPOCH,
  OTHER,
  RECORDS,
  STATUS,
  openOn,
  openRecordsWorker,
  stateSnapshot,
  statusSnapshot,
  type RecordsWorker,
} from "./records-worker-rig";

const BODY = "artifact.subscribe";

const workers: RecordsWorker[] = [];
afterEach(() => {
  for (const worker of workers.splice(0)) worker.handle.dispose();
});

/** A state2Read1 task with a matched record mode and one document demanded. */
async function openReadTaskWithDocument(): Promise<RecordsWorker> {
  const worker = await openRecordsWorker({
    major: 1,
    statusMinor: 7,
    waitForRecordsLead: true,
    bootProbe: true,
  });
  workers.push(worker);
  answerReadStatus(worker, EPOCH);
  await vi.waitFor(() => expect(worker.sessions(RECORDS)).toHaveLength(1));
  await leadReadRecords(worker, EPOCH);
  await worker.handle.port.call(
    "body/materialize",
    { artifactId: "artifact", sourceDocGuid: null },
    [],
  );
  await worker.settle();
  expect(worker.sessions(BODY)).toHaveLength(1);
  return worker;
}

function answerReadStatus(worker: RecordsWorker, epoch: string): void {
  worker.latest(STATUS).emitFrame(statusSnapshot(epoch, "state2Read1"), null);
}

/** The latest records stream's own snapshot, which matches the record mode. */
async function leadReadRecords(
  worker: RecordsWorker,
  epoch: string,
): Promise<void> {
  const records = worker.latest(RECORDS);
  openOn(records, 2, 1);
  records.emitFrame(stateSnapshot(epoch, "Read task"), null);
  await worker.settle();
  expect(worker.view().artifactRecordMode).toMatchObject({
    pair: "state2Read1",
    authorityEpoch: epoch,
  });
}

/** The latest document stream names an epoch the status stream never did. */
async function refuseDocumentAsStale(worker: RecordsWorker): Promise<void> {
  worker.latest(BODY).emitFrame(
    {
      kind: "unavailable",
      hasBinaryPayload: false,
      authorityEpoch: OTHER,
      artifactId: "artifact",
      code: "staleAuthorityEpoch",
      reason: "the epic replica was replaced",
      terminal: true,
    },
    null,
  );
  await worker.settle();
}

/** The reopened status stream answers, then the records stream it asks for. */
async function recoverReadTask(worker: RecordsWorker): Promise<void> {
  openOn(worker.latest(STATUS), 1, 7);
  answerReadStatus(worker, EPOCH);
  await worker.settle();
  await leadReadRecords(worker, EPOCH);
}

/** The status stream loses its connection and answers again on the next one. */
async function reconnectReadStatus(worker: RecordsWorker): Promise<void> {
  const recordsCount = worker.sessions(RECORDS).length;
  worker.latest(STATUS).emitStatus("reconnecting", null);
  await worker.settle();
  openOn(worker.latest(STATUS), 1, 7);
  answerReadStatus(worker, EPOCH);
  await vi.waitFor(() =>
    expect(worker.sessions(RECORDS)).toHaveLength(recordsCount + 1),
  );
  await leadReadRecords(worker, EPOCH);
}

/** The document stream serves its text, as it does before anyone edits. */
async function serveDocumentText(worker: RecordsWorker): Promise<void> {
  const source = new Y.Doc();
  source.getXmlFragment("body").insert(0, [new Y.XmlText("Served text")]);
  openOn(worker.latest(BODY), 1, 0);
  worker.latest(BODY).emitFrame(
    {
      kind: "doc",
      authorityEpoch: EPOCH,
      artifactId: "artifact",
      docGuid: "served",
      stateVectorBase64: "AA==",
      hasBinaryPayload: true,
    },
    Y.encodeStateAsUpdate(source),
  );
  source.destroy();
  await worker.settle();
}

describe("a task-selected worker whose document stream reports a replaced authority", () => {
  it("asks the open status stream again when its epoch never moved, and publishes the record mode from the answer", async () => {
    const worker = await openReadTaskWithDocument();

    await refuseDocumentAsStale(worker);
    expect(worker.view().artifactRecordMode).toBeNull();
    expect(worker.sessions(STATUS)).toHaveLength(2);
    expect(worker.status.closeCount()).toBe(1);

    await recoverReadTask(worker);
  });

  it("asks nothing more for a second refusal on the same connection", async () => {
    const worker = await openReadTaskWithDocument();
    await refuseDocumentAsStale(worker);
    await recoverReadTask(worker);
    // The document is demanded still, so it is dialled again.
    expect(worker.sessions(BODY)).toHaveLength(2);

    await refuseDocumentAsStale(worker);

    expect(worker.sessions(STATUS)).toHaveLength(2);
    expect(worker.sessions(BODY)).toHaveLength(2);
    expect(worker.latest(BODY).closeCount()).toBe(1);
    expect(worker.view().artifactRecordMode).toMatchObject({
      pair: "state2Read1",
      authorityEpoch: EPOCH,
    });
  });

  it("asks again for a refusal on the status stream's next connection", async () => {
    const worker = await openReadTaskWithDocument();
    await refuseDocumentAsStale(worker);
    await recoverReadTask(worker);
    await reconnectReadStatus(worker);
    expect(worker.sessions(STATUS)).toHaveLength(2);

    await refuseDocumentAsStale(worker);

    expect(worker.sessions(STATUS)).toHaveLength(3);
    expect(worker.view().artifactRecordMode).toBeNull();
    await recoverReadTask(worker);
  });

  it("still follows the status stream into the epoch a refusal named", async () => {
    const worker = await openReadTaskWithDocument();
    await refuseDocumentAsStale(worker);
    await recoverReadTask(worker);
    const held = worker.view().artifactRecordMode?.replicaGeneration ?? 0;
    const recordsCount = worker.sessions(RECORDS).length;

    answerReadStatus(worker, OTHER);
    await vi.waitFor(() =>
      expect(worker.sessions(RECORDS)).toHaveLength(recordsCount + 1),
    );
    await leadReadRecords(worker, OTHER);

    expect(worker.view().artifactRecordMode?.replicaGeneration).toBeGreaterThan(
      held,
    );
  });

  it("replaces a ready task that holds a document's text when the refusal follows a lost connection", async () => {
    const worker = await openReadTaskWithDocument();
    // A signed-in viewer is what makes the held text a named computer's body.
    worker.handle.currentUser("viewer", 1);
    await serveDocumentText(worker);
    expect(worker.view().poolTaskStatus).toBe("status-ready");
    await reconnectReadStatus(worker);

    await refuseDocumentAsStale(worker);

    expect(worker.view().poolTaskStatus).toBe("replace");
    expect(worker.view().artifactRecordMode).toBeNull();
    expect(worker.sessions(STATUS)).toHaveLength(1);
  });

  it("keeps the status stream that reports the new epoch itself", async () => {
    const worker = await openReadTaskWithDocument();

    answerReadStatus(worker, OTHER);
    await worker.settle();
    await leadReadRecords(worker, OTHER);

    expect(worker.sessions(STATUS)).toHaveLength(1);
    expect(worker.status.closeCount()).toBe(0);
  });
});
