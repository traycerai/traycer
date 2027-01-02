import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { readHostOwner } from "@/lib/host/host-owner";

import {
  attachFileAttachment,
  type FileAttachmentUploadClient,
  type PutFileBlob,
} from "@/lib/composer/file-attachment-upload";
import {
  NO_FILES,
  sendableContent,
  supplyMessageFiles,
  type MessageFilesOutcome,
  type MessageFilesTarget,
} from "@/lib/composer/message-files";
import { endDraftMirrorWrites } from "@/lib/drafts/draft-mirror-write-lifetime";
import {
  installHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  deviceFile,
  docOfDeviceFiles,
  type DeviceFile,
} from "@/lib/composer/__tests__/file-computer-fixtures";
import {
  okPut,
  recordingSettle,
  testWritePress,
  UNUSED_REQUESTER,
} from "@/lib/composer/__tests__/file-attachment-fixtures";

const PERSON_HOST = "person-computer";
const TEAM_HOST = "team-computer";
const UNLISTED_HOST = "unlisted-computer";

type Owner = "person" | "team" | "unknown";

const HOST_OF: Readonly<Record<Owner, string>> = {
  person: PERSON_HOST,
  team: TEAM_HOST,
  unknown: UNLISTED_HOST,
};

interface Answer {
  readonly missing: string[];
  readonly unread: string[];
}

const NOTHING_LACKING: Answer = { missing: [], unread: [] };

function fakeQuestion() {
  return vi.fn<FileAttachmentUploadClient["requestWithOptions"]>();
}

function targetOn(
  hostId: string,
  requestWithOptions: FileAttachmentUploadClient["requestWithOptions"],
): MessageFilesTarget {
  return {
    hostId,
    hostOwner: null,
    client: { ...UNUSED_REQUESTER, requestWithOptions },
    epicId: "epic-files",
    chatId: "chat-files",
  };
}

function supply(input: {
  readonly content: JsonContent;
  readonly target: MessageFilesTarget | null;
  readonly held: ReadonlyArray<DeviceFile>;
  readonly put: PutFileBlob;
}): Promise<MessageFilesOutcome> {
  return supplyMessageFiles({
    content: input.content,
    target: input.target,
    readHeld: (hash) =>
      Promise.resolve(input.held.find((file) => file.hash === hash)?.bytes),
    put: input.put,
    press: testWritePress().press,
    signal: null,
  });
}

beforeEach(() => {
  installHostDirectoryRows([
    sandboxHostEntry(PERSON_HOST, null),
    sandboxHostEntry(TEAM_HOST, { id: "team-1", name: "Team" }),
  ]);
});

afterEach(() => {
  resetHostConnectionRegistryForTest();
});

describe("supplyMessageFiles", () => {
  it.each<{
    readonly where: "on the computer" | "on this device" | "nowhere";
    readonly owner: Owner;
    readonly kind: "supplied" | "missing";
    readonly puts: number;
    readonly questions: number;
  }>([
    {
      where: "on the computer",
      owner: "person",
      kind: "supplied",
      puts: 0,
      questions: 1,
    },
    {
      where: "on the computer",
      owner: "team",
      kind: "supplied",
      puts: 0,
      questions: 1,
    },
    {
      where: "on the computer",
      owner: "unknown",
      kind: "supplied",
      puts: 0,
      questions: 1,
    },
    {
      where: "on this device",
      owner: "person",
      kind: "supplied",
      puts: 1,
      questions: 2,
    },
    {
      where: "on this device",
      owner: "team",
      kind: "supplied",
      puts: 1,
      questions: 2,
    },
    {
      where: "on this device",
      owner: "unknown",
      kind: "supplied",
      puts: 1,
      questions: 2,
    },
    {
      where: "nowhere",
      owner: "person",
      kind: "supplied",
      puts: 0,
      questions: 1,
    },
    { where: "nowhere", owner: "team", kind: "missing", puts: 0, questions: 1 },
    {
      where: "nowhere",
      owner: "unknown",
      kind: "supplied",
      puts: 0,
      questions: 1,
    },
  ])(
    "answers $kind for a file $where, on a computer whose owner is: $owner",
    async ({ where, owner, kind, puts, questions }) => {
      const file = await deviceFile("report.csv");
      const lacking: Answer = { missing: [file.hash], unread: [] };
      const question = fakeQuestion().mockResolvedValue(
        where === "on the computer" ? NOTHING_LACKING : lacking,
      );
      if (where === "on this device") {
        question
          .mockResolvedValueOnce(lacking)
          .mockResolvedValue(NOTHING_LACKING);
      }
      const put = okPut();

      const outcome = await supply({
        content: docOfDeviceFiles([file]),
        target: targetOn(HOST_OF[owner], question),
        held: where === "on this device" ? [file] : [],
        put,
      });

      expect(outcome).toMatchObject(
        kind === "missing" ? { kind, fileNames: ["report.csv"] } : { kind },
      );
      expect(put).toHaveBeenCalledTimes(puts);
      // A read of the person's cloud drafts is not a question to the computer.
      expect(
        question.mock.calls.filter(([method]) => method === "drafts.findFiles"),
      ).toHaveLength(questions);
    },
  );

  it.each<{
    readonly label: string;
    readonly answer: (hash: string) => Answer;
    readonly owner: Owner;
    readonly kind: "supplied" | "failed";
  }>([
    {
      label: "a file whose cloud read failed",
      answer: (hash) => ({ missing: [], unread: [hash] }),
      owner: "team",
      kind: "failed",
    },
    {
      label: "a file whose cloud read failed",
      answer: (hash) => ({ missing: [], unread: [hash] }),
      owner: "person",
      kind: "supplied",
    },
    {
      label: "a file that is in both lists",
      answer: (hash) => ({ missing: [hash], unread: [hash] }),
      owner: "team",
      kind: "failed",
    },
    {
      label: "digests nobody asked about",
      answer: () => ({
        missing: ["f".repeat(64)],
        unread: ["e".repeat(64)],
      }),
      owner: "team",
      kind: "supplied",
    },
  ])(
    "answers $kind for $label, on a computer whose owner is: $owner",
    async ({ answer, owner, kind }) => {
      const file = await deviceFile("a.txt");

      const outcome = await supply({
        content: docOfDeviceFiles([file]),
        target: targetOn(
          HOST_OF[owner],
          fakeQuestion().mockResolvedValue(answer(file.hash)),
        ),
        held: [],
        put: okPut(),
      });

      expect(outcome).toMatchObject({ kind });
    },
  );

  it.each([
    { lackingAnswers: 2, kind: "supplied" },
    { lackingAnswers: 3, kind: "failed" },
  ] as const)(
    "uploads a second time a file still lacking, and answers $kind after $lackingAnswers lacking answers",
    async ({ lackingAnswers, kind }) => {
      const file = await deviceFile("a.txt");
      const question = fakeQuestion().mockResolvedValue(NOTHING_LACKING);
      for (let answer = 0; answer < lackingAnswers; answer += 1) {
        question.mockResolvedValueOnce({ missing: [file.hash], unread: [] });
      }
      const put = okPut();

      const outcome = await supply({
        content: docOfDeviceFiles([file]),
        target: targetOn(TEAM_HOST, question),
        held: [file],
        put,
      });

      expect(outcome).toMatchObject({ kind });
      expect(put).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    [
      "an unsatisfied method floor",
      new HostMethodVersionUnsatisfiedError({
        requirement: {
          method: "drafts.findFiles",
          version: { major: 1, minor: 0 },
        },
        negotiated: undefined,
        requestId: "request-1",
        method: "drafts.findFiles",
        hostId: TEAM_HOST,
      }),
    ],
    [
      "an unserved method",
      new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "unsupported",
        requestId: "request-1",
        method: "drafts.findFiles",
        fatalDetails: null,
      }),
    ],
  ])(
    "uploads once each file it holds to a team's computer that answers with %s",
    async (_label, error) => {
      const held = await deviceFile("held.txt");
      const gone = await deviceFile("gone.txt");
      const put = okPut();

      const outcome = await supply({
        content: docOfDeviceFiles([held, gone]),
        target: targetOn(TEAM_HOST, fakeQuestion().mockRejectedValue(error)),
        held: [held],
        put,
      });

      expect(outcome).toMatchObject({ kind: "supplied" });
      expect(put.mock.calls.map(([sent]) => sent.request.sha256)).toEqual([
        held.hash,
      ]);
    },
  );

  it("fails on another error of the question, for a person's computer too", async () => {
    const file = await deviceFile("a.txt");
    const put = okPut();

    const outcome = await supply({
      content: docOfDeviceFiles([file]),
      target: targetOn(
        PERSON_HOST,
        fakeQuestion().mockRejectedValue(new Error("timed out")),
      ),
      held: [file],
      put,
    });

    expect(outcome).toEqual({ kind: "failed" });
    expect(put).not.toHaveBeenCalled();
  });

  it("answers outdated when the computer refuses an upload as outdated", async () => {
    const file = await deviceFile("a.txt");

    const outcome = await supply({
      content: docOfDeviceFiles([file]),
      target: targetOn(
        PERSON_HOST,
        fakeQuestion().mockResolvedValue({
          missing: [file.hash],
          unread: [],
        }),
      ),
      held: [file],
      put: vi.fn<PutFileBlob>().mockRejectedValue(
        new HostRpcError({
          code: "E_HOST_UNSUPPORTED",
          message: "unsupported",
          requestId: "request-1",
          method: "drafts.putBlob",
          fatalDetails: null,
        }),
      ),
    });

    expect(outcome).toEqual({ kind: "outdated" });
  });

  it("fails without a connection, and asks nothing for a message without files", async () => {
    const file = await deviceFile("a.txt");
    const put = okPut();

    await expect(
      supply({
        content: docOfDeviceFiles([file]),
        target: null,
        held: [file],
        put,
      }),
    ).resolves.toEqual({ kind: "failed" });
    await expect(
      supply({ content: docOfDeviceFiles([]), target: null, held: [], put }),
    ).resolves.toMatchObject({ kind: "supplied" });

    const question = fakeQuestion();
    await expect(
      supply({
        content: docOfDeviceFiles([]),
        target: targetOn(TEAM_HOST, question),
        held: [],
        put,
      }),
    ).resolves.toMatchObject({ kind: "supplied" });
    expect(question).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it.each<{
    readonly label: string;
    readonly end: (surface: AbortController, signIn: () => void) => void;
  }>([
    { label: "the account changes", end: () => endDraftMirrorWrites() },
    { label: "the sign-in ends", end: (_surface, signIn) => signIn() },
    { label: "the surface goes away", end: (surface) => surface.abort() },
  ])(
    "ends without an upload when $label during the question",
    async ({ end }) => {
      const file = await deviceFile("a.txt");
      const asked = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<Answer>();
      const question = fakeQuestion().mockImplementation(() => {
        asked.resolve();
        return answer.promise;
      });
      const put = okPut();
      const surface = new AbortController();
      const writePress = testWritePress();

      const outcome = supplyMessageFiles({
        content: docOfDeviceFiles([file]),
        target: targetOn(TEAM_HOST, question),
        readHeld: () => Promise.resolve(file.bytes),
        put,
        press: writePress.press,
        signal: surface.signal,
      });
      await asked.promise;
      end(surface, writePress.end);
      answer.resolve({ missing: [file.hash], unread: [] });

      await expect(outcome).resolves.toEqual({ kind: "ended" });
      expect(put).not.toHaveBeenCalled();
    },
  );

  describe("whose computer changes owner", () => {
    const MOVED = [sandboxHostEntry(PERSON_HOST, { id: "team-1", name: "T" })];

    async function supplyAcross(rows: typeof MOVED) {
      const file = await deviceFile("a.txt");
      const asked = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<Answer>();
      const put = okPut();
      const outcome = supplyMessageFiles({
        content: docOfDeviceFiles([file]),
        target: {
          ...targetOn(
            PERSON_HOST,
            fakeQuestion().mockImplementation(() => {
              asked.resolve();
              return answer.promise;
            }),
          ),
          hostOwner: readHostOwner(PERSON_HOST),
        },
        readHeld: () => Promise.resolve(file.bytes),
        put,
        press: testWritePress().press,
        signal: null,
      });
      await asked.promise;
      installHostDirectoryRows(rows);
      answer.resolve({ missing: [file.hash], unread: [] });
      return { outcome: await outcome, put };
    }

    it("uploads nothing to the new owner", async () => {
      const { outcome, put } = await supplyAcross(MOVED);
      expect(outcome).toEqual({ kind: "new-owner" });
      expect(put).not.toHaveBeenCalled();
    });

    it("stops an upload that has not left yet", async () => {
      const { put } = await supplyAcross([sandboxHostEntry(PERSON_HOST, null)]);
      const signal = put.mock.calls[0][0].signal;
      expect(hostDispatchIsCurrent(signal)).toBe(true);
      installHostDirectoryRows(MOVED);
      expect(hostDispatchIsCurrent(signal)).toBe(false);
    });
  });

  it("returns ended instead of failed when the sign-in ends while an upload is running", async () => {
    const file = await deviceFile("a.txt");
    const putStarted = Promise.withResolvers<void>();
    const finishPut = Promise.withResolvers<{ ok: true }>();
    const question = fakeQuestion().mockResolvedValue({
      missing: [file.hash],
      unread: [],
    });
    const put = vi.fn<PutFileBlob>().mockImplementation(() => {
      putStarted.resolve();
      return finishPut.promise;
    });
    const writePress = testWritePress();

    const outcome = supplyMessageFiles({
      content: docOfDeviceFiles([file]),
      target: targetOn(PERSON_HOST, question),
      readHeld: () => Promise.resolve(file.bytes),
      put,
      press: writePress.press,
      signal: null,
    });
    await putStarted.promise;
    writePress.end();
    finishPut.resolve({ ok: true });

    await expect(outcome).resolves.toEqual({ kind: "ended" });
    expect(question).toHaveBeenCalledTimes(1);
  });
});

describe("an upload already running", () => {
  /** A computer that has `file` once one put of it was let through. */
  function heldComputer(file: DeviceFile) {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let stored = false;
    const put = vi.fn<PutFileBlob>().mockImplementation(async () => {
      started.resolve();
      await release.promise;
      stored = true;
      return { ok: true };
    });
    const question = fakeQuestion().mockImplementation(() =>
      Promise.resolve({ missing: stored ? [] : [file.hash], unread: [] }),
    );
    return { put, question, started: started.promise, release };
  }

  /** Every step of a second send up to the upload is an already-settled promise. */
  async function reachTheUpload(): Promise<void> {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      vi.useRealTimers();
    }
  }

  it("is waited for by a second send of the file", async () => {
    const file = await deviceFile("a.txt");
    const computer = heldComputer(file);
    const send = () =>
      supply({
        content: docOfDeviceFiles([file]),
        target: targetOn(TEAM_HOST, computer.question),
        held: [file],
        put: computer.put,
      });

    const first = send();
    await computer.started;
    const second = send();
    await reachTheUpload();
    computer.release.resolve();

    await expect(first).resolves.toMatchObject({ kind: "supplied" });
    await expect(second).resolves.toMatchObject({ kind: "supplied" });
    expect(computer.put).toHaveBeenCalledTimes(1);
  });

  it("is waited for when the composer started it on attach", async () => {
    installFreshIndexedDb();
    const file = await deviceFile("a.txt");
    const computer = heldComputer(file);
    const target = targetOn(TEAM_HOST, computer.question);
    await attachFileAttachment({
      file: new File([file.bytes], file.fileName),
      destination: { target, awaitsUpload: true },
      press: testWritePress().press,
      put: computer.put,
      insert: () => "inserted",
      settle: recordingSettle(),
    });
    await computer.started;

    const outcome = supply({
      content: docOfDeviceFiles([file]),
      target,
      held: [file],
      put: computer.put,
    });
    await reachTheUpload();
    computer.release.resolve();

    await expect(outcome).resolves.toMatchObject({ kind: "supplied" });
    expect(computer.put).toHaveBeenCalledTimes(1);
  });
});

describe("sendableContent", () => {
  it("answers the content only where the step settled each file it names", async () => {
    const settled = await deviceFile("a.txt");
    const attachedSince = await deviceFile("b.txt");
    const content = docOfDeviceFiles([settled]);
    const outcome = await supply({
      content,
      target: targetOn(
        TEAM_HOST,
        fakeQuestion().mockResolvedValue(NOTHING_LACKING),
      ),
      held: [],
      put: okPut(),
    });
    if (outcome.kind !== "supplied") throw new Error("expected supplied files");

    expect(sendableContent(content, outcome.files)).toBe(content);
    expect(
      sendableContent(
        docOfDeviceFiles([settled, attachedSince]),
        outcome.files,
      ),
    ).toBeNull();
    expect(sendableContent(content, NO_FILES)).toBeNull();
    const plain = docOfDeviceFiles([]);
    expect(sendableContent(plain, NO_FILES)).toBe(plain);
  });
});
