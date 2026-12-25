import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { DraftWrite } from "@traycer/protocol/host";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { draftsFindFilesRequestSchema } from "@traycer/protocol/host/drafts/schemas";
import { HostMethodVersionUnsatisfiedError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

import {
  attachFileAttachment,
  type FileAttachmentUploadClient,
} from "@/lib/composer/file-attachment-upload";
import { forgetConfirmedDraftBlobs } from "@/lib/drafts/draft-blob-transport";
import { supplySavedDraftFiles } from "@/lib/drafts/saved-draft-files";
import {
  installHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { keptFile } from "@/lib/composer/__tests__/draft-file-sweep";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  docOfFileNodes,
  fileNodeAttrs,
  freshHostId,
  testWritePress,
  uniqueFile,
  UNUSED_REQUESTER,
} from "@/lib/composer/__tests__/file-attachment-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";

// The account `UNUSED_REQUESTER` sends as.
const USER = "user-file-uploads";

function signIn(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: userId },
  });
}

function savedDraft(content: JsonContent): DraftWrite {
  return savedDraftAt(content, "landing", { epicId: null, chatId: null });
}

function savedDraftAt(
  content: JsonContent,
  kind: "landing" | "chat-composer",
  place: { readonly epicId: string | null; readonly chatId: string | null },
): DraftWrite {
  return {
    draftId: "draft-saved-files",
    kind,
    target: { ...place, blockId: null },
    revision: 1,
    lastTouchedAt: 1,
    workspace: null,
    supersedes: null,
    portable: {
      content,
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

/** A file this device holds. */
async function heldFile(): Promise<{
  readonly hash: string;
  readonly content: JsonContent;
}> {
  const file = await keptFile();
  file.end();
  return file;
}

interface Computer {
  readonly hostId: string;
  readonly client: FileAttachmentUploadClient;
  /** Digests the computer has. */
  readonly has: Set<string>;
  /** The methods asked for, in order. */
  readonly asked: () => ReadonlyArray<string>;
  readonly request: Mock<FileAttachmentUploadClient["requestWithOptions"]>;
}

/** A computer in the directory, owned by `team` or else the person, that keeps what is put to it. */
function computer(team: { id: string; name: string } | null): Computer {
  const hostId = freshHostId("saved-files-host");
  installHostDirectoryRows([sandboxHostEntry(hostId, team)]);
  const has = new Set<string>();
  const request = vi
    .fn<FileAttachmentUploadClient["requestWithOptions"]>()
    .mockImplementation((method, params) => {
      if ("sha256" in params) {
        has.add(String(params.sha256));
        return Promise.resolve({ ok: true });
      }
      if (method !== "drafts.findFiles")
        throw new Error(`unexpected request ${method}`);
      return Promise.resolve({
        missing: draftsFindFilesRequestSchema
          .parse(params)
          .files.map(({ sha256 }) => sha256)
          .filter((sha256) => !has.has(sha256)),
        unread: [],
      });
    });
  return {
    hostId,
    client: { ...UNUSED_REQUESTER, requestWithOptions: request },
    has,
    asked: () => request.mock.calls.map(([method]) => method),
    request,
  };
}

function save(to: Computer, content: JsonContent): Promise<void> {
  return supplySavedDraftFiles(savedDraft(content), to);
}

beforeEach(() => {
  installFreshIndexedDb();
  resetNegotiatedManifests();
  signIn(USER);
});

afterEach(() => {
  resetHostConnectionRegistryForTest();
  resetNegotiatedManifests();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("a draft saved on a person's computer", () => {
  it("sends the files that computer lacks once, however often it is saved", async () => {
    const file = await heldFile();
    const host = computer(null);

    await save(host, file.content);
    await save(host, file.content);

    expect(host.asked()).toEqual(["drafts.findFiles", "drafts.putBlob"]);
    expect([...host.has]).toEqual([file.hash]);
  });

  it("sends nothing the computer has, and does not ask again", async () => {
    const file = await heldFile();
    const host = computer(null);
    host.has.add(file.hash);

    await save(host, file.content);
    await save(host, file.content);

    expect(host.asked()).toEqual(["drafts.findFiles"]);
  });

  it("asks once and uploads once for two saves in quick succession", async () => {
    const file = await heldFile();
    const host = computer(null);

    await Promise.all([save(host, file.content), save(host, file.content)]);

    expect(host.asked()).toEqual(["drafts.findFiles", "drafts.putBlob"]);
  });

  it("neither asks about nor sends again a file that was uploaded on attach", async () => {
    const host = computer(null);
    const upload = Promise.withResolvers<{ ok: true }>();
    const stored = Promise.withResolvers<void>();
    let content = docOfFileNodes([]);
    const put = vi.fn(() => upload.promise);
    await attachFileAttachment({
      file: uniqueFile("attached.txt"),
      destination: { target: host, awaitsUpload: true },
      press: testWritePress().press,
      put,
      insert: (attrs) => {
        content = docOfFileNodes([attrs]);
        return "inserted";
      },
      settle: () => stored.resolve(),
    });

    await save(host, content);
    upload.resolve({ ok: true });
    await stored.promise;
    await save(host, content);

    expect(host.asked()).toEqual([]);
    expect(put).toHaveBeenCalledTimes(1);
  });

  it("sends a file once to a computer that cannot be asked", async () => {
    const file = await heldFile();
    const host = computer(null);
    host.request.mockRejectedValueOnce(
      new HostMethodVersionUnsatisfiedError({
        requirement: {
          method: "drafts.findFiles",
          version: { major: 1, minor: 0 },
        },
        negotiated: undefined,
        requestId: "request-1",
        method: "drafts.findFiles",
        hostId: host.hostId,
      }),
    );

    await save(host, file.content);
    await save(host, file.content);

    expect(host.asked()).toEqual(["drafts.findFiles", "drafts.putBlob"]);
  });

  it("asks and reads nothing for a computer that takes no files", async () => {
    const file = await heldFile();
    const host = computer(null);
    recordNegotiatedHostManifest(host.hostId, {
      "drafts.putBlob": { major: 1, minor: 1 },
    });

    await save(host, file.content);

    expect(host.asked()).toEqual([]);
  });

  it.each(["the question", "the upload"] as const)(
    "tries again after the next save when %s fails",
    async (failing) => {
      const file = await heldFile();
      const host = computer(null);
      if (failing === "the upload") {
        host.request.mockResolvedValueOnce({
          missing: [file.hash],
          unread: [],
        });
      }
      host.request.mockRejectedValueOnce(new Error("no answer"));

      await expect(save(host, file.content)).resolves.toBeUndefined();
      expect([...host.has]).toEqual([]);
      await save(host, file.content);

      expect([...host.has]).toEqual([file.hash]);
    },
  );

  it("sends nothing after the account changes during the question, and confirms nothing for the next one", async () => {
    const file = await heldFile();
    const host = computer(null);
    const answer = Promise.withResolvers<{
      missing: string[];
      unread: string[];
    }>();
    const asked = Promise.withResolvers<void>();
    host.request.mockImplementationOnce(() => {
      asked.resolve();
      return answer.promise;
    });

    const first = save(host, file.content);
    await asked.promise;
    signIn("user-next");
    answer.resolve({ missing: [file.hash], unread: [] });
    await first;
    expect(host.asked()).toEqual(["drafts.findFiles"]);

    await save(host, file.content);

    expect(host.asked().slice(1)).toContain("drafts.findFiles");
  });

  it("asks only for the person's own files when the draft is in a task's chat", async () => {
    const file = await heldFile();
    const host = computer(null);
    host.has.add(file.hash);

    await supplySavedDraftFiles(
      savedDraftAt(file.content, "chat-composer", {
        epicId: "epic-1",
        chatId: "chat-1",
      }),
      host,
    );

    expect(host.request).toHaveBeenCalledWith(
      "drafts.findFiles",
      expect.objectContaining({ epicId: null, chatId: null }),
      expect.anything(),
    );
  });

  it("asks the computer again after its session began anew", async () => {
    const file = await heldFile();
    const host = computer(null);
    host.has.add(file.hash);

    await save(host, file.content);
    await save(host, file.content);
    expect(host.asked()).toEqual(["drafts.findFiles"]);

    forgetConfirmedDraftBlobs(host.hostId);
    await save(host, file.content);

    expect(host.asked()).toEqual(["drafts.findFiles", "drafts.findFiles"]);
  });

  it("does not count an answer that arrives after its session began anew", async () => {
    const file = await heldFile();
    const host = computer(null);
    host.has.add(file.hash);
    const answer = Promise.withResolvers<{
      missing: string[];
      unread: string[];
    }>();
    const asked = Promise.withResolvers<void>();
    host.request.mockImplementationOnce(() => {
      asked.resolve();
      return answer.promise;
    });

    const first = save(host, file.content);
    await asked.promise;
    forgetConfirmedDraftBlobs(host.hostId);
    answer.resolve({ missing: [], unread: [] });
    await first;

    await save(host, file.content);

    expect(host.asked()).toEqual(["drafts.findFiles", "drafts.findFiles"]);
  });
});

describe("a saved draft whose files are not sent", () => {
  it("makes no request for a team's computer", async () => {
    const file = await heldFile();
    const host = computer({ id: "team-1", name: "Team" });

    await save(host, file.content);

    expect(host.asked()).toEqual([]);
  });

  it("makes no request while the computer's owner is not known", async () => {
    const file = await heldFile();
    const host = computer(null);
    installHostDirectoryRows([]);

    await save(host, file.content);

    expect(host.asked()).toEqual([]);
  });

  it("makes no request for an interview draft, a draft without files or a file this device lacks", async () => {
    const file = await heldFile();
    const host = computer(null);

    await supplySavedDraftFiles(
      {
        ...savedDraft(file.content),
        kind: "interview",
        target: { epicId: "epic-1", chatId: "chat-1", blockId: "block-1" },
        portable: { pageIndex: 0, answers: [] },
      },
      host,
    );
    await save(host, docOfFileNodes([]));
    await save(host, docOfFileNodes([fileNodeAttrs({ hash: "a".repeat(64) })]));

    expect(host.asked()).toEqual([]);
  });
});
