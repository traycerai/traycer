/** A message's file that this device lacks and the person's cloud drafts may hold. */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import type { RpcErrorCode } from "@traycer/protocol/framework/versioned-rpc-types";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  supplyMessageFiles,
  type MessageFilesOutcome,
} from "@/lib/composer/message-files";
import type {
  FileAttachmentUploadClient,
  PutFileBlob,
} from "@/lib/composer/file-attachment-upload";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import { sha256Hex } from "@/lib/composer/landing-image-store";
import {
  docOfFileNodes,
  fileNodeAttrs,
  freshHostId,
  putOnlyRequester,
  testWritePress,
} from "@/lib/composer/__tests__/file-attachment-fixtures";

const TEAM: HostOwnerPrincipal = {
  kind: "team",
  id: "team-1",
  name: "Team",
};
const PERSON: HostOwnerPrincipal = { kind: "user", id: "user-1" };

interface TestFile {
  readonly hash: string;
  readonly fileName: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

async function testFile(fileName: string): Promise<TestFile> {
  const bytes = new TextEncoder().encode(`${fileName} ${crypto.randomUUID()}`);
  return { hash: await sha256Hex(bytes), fileName, bytes };
}

function rpcError(method: string, code: RpcErrorCode): HostRpcError {
  return new HostRpcError({
    code,
    message: code,
    requestId: "request-1",
    method,
    fatalDetails: null,
  });
}

interface Rig {
  readonly send: (files: readonly TestFile[]) => Promise<MessageFilesOutcome>;
  /** The digests read from the person's cloud drafts, in order. */
  readonly cloudReads: string[];
  /** The digests the computer has. */
  readonly stored: Set<string>;
  readonly put: Mock<PutFileBlob>;
}

/**
 * A computer that starts with no file, and the cloud drafts behind it: `cloud`
 * names the files there, or how their read fails.
 */
function rig(input: {
  readonly owner: HostOwnerPrincipal | null;
  readonly cloud: readonly TestFile[] | RpcErrorCode;
  readonly unreadable: readonly TestFile[];
  readonly answersFindFiles: boolean;
  readonly onDevice: readonly TestFile[];
  readonly signal: AbortSignal | null;
}): Rig {
  const { owner, cloud } = input;
  const hostId = freshHostId("host");
  const entry = { ...remoteEntry(hostId, null), owner };
  installHostConnectionRegistrySource({
    directory: {
      findById: (id) => (id === hostId ? entry : null),
      onDirectoryChanged: () => ({ dispose: () => undefined }),
    },
    leases: null,
  });
  const cloudReads: string[] = [];
  const stored = new Set<string>();
  const put = vi.fn<PutFileBlob>(({ request }) => {
    stored.add(request.sha256);
    return Promise.resolve({ ok: true });
  });
  const findFiles = (files: readonly { readonly sha256: string }[]) => {
    if (!input.answersFindFiles)
      throw rpcError("drafts.findFiles", "E_HOST_UNSUPPORTED");
    return {
      missing: files
        .map(({ sha256 }) => sha256)
        .filter((hash) => !stored.has(hash)),
      unread: [],
    };
  };
  const readFile = (sha256: string) => {
    cloudReads.push(sha256);
    if (typeof cloud === "string") throw rpcError("drafts.readFile", cloud);
    if (input.unreadable.some(({ hash }) => hash === sha256))
      throw rpcError("drafts.readFile", "RPC_ERROR");
    const file = cloud.find(({ hash }) => hash === sha256);
    return file === undefined
      ? { ok: false, reason: "missing" }
      : { ok: true, bytesBase64: bytesToBase64(file.bytes) };
  };
  const request = async (
    method: string,
    params: {
      readonly files?: readonly { readonly sha256: string }[];
      readonly sha256?: string;
    },
  ): Promise<unknown> => {
    await Promise.resolve();
    if (method === "drafts.findFiles") return findFiles(params.files ?? []);
    if (method === "drafts.readFile") return readFile(params.sha256 ?? "");
    throw new Error(`unexpected ${method}`);
  };
  const client = putOnlyRequester(
    request as FileAttachmentUploadClient["requestWithOptions"],
  );
  return {
    cloudReads,
    stored,
    put,
    send: (files) =>
      supplyMessageFiles({
        content: docOfFileNodes(files.map((file) => fileNodeAttrs(file))),
        target: {
          hostId,
          hostOwner: null,
          client,
          epicId: "epic-1",
          chatId: "chat-1",
        },
        readHeld: (hash) =>
          Promise.resolve(
            input.onDevice.find((file) => file.hash === hash)?.bytes,
          ),
        put,
        press: testWritePress().press,
        signal: input.signal,
      }),
  };
}

const DEFAULTS = {
  unreadable: [],
  answersFindFiles: true,
  onDevice: [],
  signal: null,
};

beforeEach(resetHostConnectionRegistryForTest);
afterEach(resetHostConnectionRegistryForTest);

describe("a file that only the person's cloud drafts hold", () => {
  it.each([
    { whose: "a team's computer", owner: TEAM },
    { whose: "a computer whose owner is not known", owner: null },
  ])("is read there and uploaded to $whose", async ({ owner }) => {
    const file = await testFile("plan.pdf");
    const { send, cloudReads, put } = rig({
      ...DEFAULTS,
      owner,
      cloud: [file],
    });

    expect((await send([file])).kind).toBe("supplied");

    expect(cloudReads).toEqual([file.hash]);
    expect(put.mock.calls.map(([{ request }]) => request)).toEqual([
      {
        kind: "file",
        sha256: file.hash,
        bytesBase64: bytesToBase64(file.bytes),
        fileName: "plan.pdf",
        mediaType: "text/plain",
      },
    ]);
  });

  it("is left to a person's own computer, which reads it itself", async () => {
    const file = await testFile("plan.pdf");
    const { send, cloudReads, put } = rig({
      ...DEFAULTS,
      owner: PERSON,
      cloud: [file],
    });

    expect((await send([file])).kind).toBe("supplied");

    expect(cloudReads).toEqual([]);
    expect(put).not.toHaveBeenCalled();
  });

  it("is not read there when this device holds it too", async () => {
    const file = await testFile("plan.pdf");
    const { send, cloudReads, stored } = rig({
      ...DEFAULTS,
      owner: TEAM,
      cloud: [file],
      onDevice: [file],
    });

    expect((await send([file])).kind).toBe("supplied");

    expect(cloudReads).toEqual([]);
    expect(stored).toEqual(new Set([file.hash]));
  });

  it("reaches a computer that cannot be asked what it lacks", async () => {
    const file = await testFile("plan.pdf");
    const { send, stored } = rig({
      ...DEFAULTS,
      owner: TEAM,
      cloud: [file],
      answersFindFiles: false,
    });

    expect((await send([file])).kind).toBe("supplied");

    expect(stored).toEqual(new Set([file.hash]));
  });

  it("is not uploaded once the surface that sends is gone", async () => {
    const file = await testFile("plan.pdf");
    const surface = new AbortController();
    const { send, cloudReads, put } = rig({
      ...DEFAULTS,
      owner: TEAM,
      cloud: [file],
      signal: surface.signal,
    });
    vi.spyOn(cloudReads, "push").mockImplementationOnce(() => {
      surface.abort();
      return 1;
    });

    expect(await send([file])).toEqual({ kind: "ended" });

    expect(put).not.toHaveBeenCalled();
  });
});

describe("a file that the person's cloud drafts do not give", () => {
  it("stops a message to a team's computer, to be tried again, when the read fails", async () => {
    const file = await testFile("plan.pdf");
    const { send, put } = rig({
      ...DEFAULTS,
      owner: TEAM,
      cloud: [],
      unreadable: [file],
    });

    expect(await send([file])).toEqual({ kind: "failed" });

    expect(put).not.toHaveBeenCalled();
  });

  it("is not called missing for a failed read beside a file that is missing for certain", async () => {
    const unreadable = await testFile("plan.pdf");
    const nowhere = await testFile("notes.txt");
    const { send } = rig({
      ...DEFAULTS,
      owner: TEAM,
      cloud: [],
      unreadable: [unreadable],
    });

    expect(await send([unreadable, nowhere])).toEqual({
      kind: "missing",
      fileNames: ["notes.txt"],
    });
  });

  it("stays unread after another file was uploaded and the computer asked again", async () => {
    const unreadable = await testFile("plan.pdf");
    const held = await testFile("notes.txt");
    const { send, cloudReads } = rig({
      ...DEFAULTS,
      owner: TEAM,
      cloud: [],
      unreadable: [unreadable],
      onDevice: [held],
    });

    expect(await send([unreadable, held])).toEqual({ kind: "failed" });

    expect(cloudReads).toEqual([unreadable.hash]);
  });

  it.each(["E_HOST_UNSUPPORTED", "E_COMPUTER_NEEDED"] as const)(
    "is missing where nothing serves the read (%s)",
    async (code) => {
      const file = await testFile("plan.pdf");
      const { send } = rig({ ...DEFAULTS, owner: TEAM, cloud: code });

      expect(await send([file])).toEqual({
        kind: "missing",
        fileNames: ["plan.pdf"],
      });
    },
  );

  it.each([
    { result: "fails", cloud: "RPC_ERROR" as const },
    { result: "finds nothing", cloud: [] },
  ])(
    "does not stop a message while the owner is not known and the read $result",
    async ({ cloud }) => {
      const file = await testFile("plan.pdf");
      const { send, put } = rig({ ...DEFAULTS, owner: null, cloud });

      expect((await send([file])).kind).toBe("supplied");

      expect(put).not.toHaveBeenCalled();
    },
  );

  it("does not stop a message to a computer that cannot be asked when the read fails", async () => {
    const file = await testFile("plan.pdf");
    const { send, put } = rig({
      ...DEFAULTS,
      owner: TEAM,
      cloud: "RPC_ERROR",
      answersFindFiles: false,
    });

    expect((await send([file])).kind).toBe("supplied");

    expect(put).not.toHaveBeenCalled();
  });
});
