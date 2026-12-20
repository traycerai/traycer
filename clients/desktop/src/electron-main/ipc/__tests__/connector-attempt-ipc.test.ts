import { EventEmitter } from "node:events";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { StoredCredentials } from "@traycer/protocol/config/credentials";
import type { ConnectorAttemptRecord } from "@traycer-clients/shared/platform/connector-return";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import type { FileTokenStore } from "../../auth/file-token-store";
import { DesktopConnectorAttemptStore } from "../../auth/connector-attempt-store";
import type { ProofDocument } from "../pending-return-proof-slot";
import { registerConnectorAttemptIpc } from "../connector-attempt-ipc";

type RemovedListener = Parameters<FileTokenStore["onCredentialRemoved"]>[0];
type InvokeHandler = (
  event: {
    readonly sender: ProofDocument;
    readonly senderFrame: object | null | undefined;
  },
  ...args: unknown[]
) => Promise<unknown>;

class FakeDocument extends EventEmitter implements ProofDocument {
  readonly mainFrame = {};

  constructor(readonly id: number) {
    super();
  }

  isDestroyed(): boolean {
    return false;
  }
}

class FakeWindows {
  readonly ids: string[];
  private readonly records = new Map<number, string>();

  constructor(
    ids: readonly string[],
    documents: ReadonlyMap<string, FakeDocument>,
  ) {
    this.ids = [...ids];
    for (const [windowId, document] of documents) {
      this.records.set(document.id, windowId);
    }
  }

  windowIdsByRecency(): readonly string[] {
    return [...this.ids];
  }

  getRecordByWebContentsId(id: number): { readonly windowId: string } | null {
    const windowId = this.records.get(id);
    return windowId === undefined ? null : { windowId };
  }
}

class FakeBridge {
  readonly disposeFns: Array<() => void> = [];
  readonly handlers = new Map<string, InvokeHandler>();

  handleInvoke(channel: string, handler: InvokeHandler): void {
    this.handlers.set(channel, handler);
  }

  async invoke(
    channel: string,
    document: FakeDocument,
    frame: object | null,
    ...args: unknown[]
  ): Promise<unknown> {
    const handler = this.handlers.get(channel);
    if (handler === undefined)
      throw new Error("missing recorded invoke handler");
    return handler({ sender: document, senderFrame: frame }, ...args);
  }
}

class FakeCredentials {
  current: StoredCredentials | null | undefined;
  private readonly removals = new Set<RemovedListener>();

  constructor(credentials: StoredCredentials) {
    this.current = credentials;
  }

  getSettledSignIn(): Promise<StoredCredentials | null | undefined> {
    return Promise.resolve(this.current);
  }

  subscribe(_listener: Parameters<FileTokenStore["subscribe"]>[0]): () => void {
    return () => undefined;
  }

  onCredentialRemoved(listener: RemovedListener): () => void {
    this.removals.add(listener);
    return () => this.removals.delete(listener);
  }

  removed(): void {
    for (const listener of this.removals) {
      listener({
        accountId: "recorded-fake-user",
        token: "recorded-fake-token",
        legacyEmail: "person@example.invalid",
      });
    }
  }
}

const registeredBridges: FakeBridge[] = [];

interface KeyringFake {
  readonly isEncryptionAvailable: Mock<() => boolean>;
  readonly getSelectedStorageBackend: Mock<
    () => "gnome_libsecret" | "basic_text" | "unknown"
  >;
  readonly encryptString: Mock<(value: string) => Buffer>;
  readonly decryptString: Mock<(value: Buffer) => string>;
}

function makeKeyring(
  backend: "gnome_libsecret" | "basic_text" | "unknown",
): KeyringFake {
  return {
    isEncryptionAvailable: vi.fn(() => true),
    getSelectedStorageBackend: vi.fn(() => backend),
    encryptString: vi.fn((value: string) =>
      Buffer.from(`recorded-fake-ciphertext:${value}`),
    ),
    decryptString: vi.fn(decryptFakeCiphertext),
  };
}

function decryptFakeCiphertext(value: Buffer): string {
  const encoded = value.toString("utf8");
  const prefix = "recorded-fake-ciphertext:";
  if (!encoded.startsWith(prefix))
    throw new Error("fake keyring payload invalid");
  return encoded.slice(prefix.length);
}

const SCOPE = {
  userId: "recorded-fake-user",
  familyId: "recorded-fake-family",
};
const AUTHN = "https://auth.example.invalid";
const INSTALLATION = "desktop-test-installation";
const VERIFIER = "A".repeat(43);
const SELECTION = {
  catalogueId: "slack",
  part: "combined",
  offer: { tools: "disconnected", events: "disconnected" },
  actionSnapshot: { tools: null, install: null },
  serverId: null,
} as const;

function makeRecord(
  attemptId: string,
  expiresAtMs: number,
): ConnectorAttemptRecord {
  return {
    attemptId,
    verifier: VERIFIER,
    environmentId: "recorded-fake-environment",
    provider: "slack",
    selection: SELECTION,
    phaseId: null,
    expiresAtMs,
    copies: 0,
  };
}

function makeCredentials(familyId: string, marker: string): StoredCredentials {
  const payload = Buffer.from(JSON.stringify({ familyId, marker })).toString(
    "base64url",
  );
  return {
    token: `recorded-fake-header.${payload}.recorded-fake-signature`,
    refreshToken: "recorded-fake-refresh-token",
    savedAt: "2026-12-19T00:00:00.000Z",
    user: {
      id: "recorded-fake-user",
      email: "person@example.invalid",
      name: "Recorded Fake User",
    },
  };
}

function makeDocuments(ids: readonly string[]): Map<string, FakeDocument> {
  const documents = new Map<string, FakeDocument>();
  ids.forEach((id, index) => documents.set(id, new FakeDocument(index + 1)));
  return documents;
}

function register(
  credentialsPath: string,
  credentials: FakeCredentials,
  keyring: KeyringFake,
  platform: NodeJS.Platform,
  ids: readonly string[],
  documents: ReadonlyMap<string, FakeDocument>,
): {
  readonly bridge: FakeBridge;
  readonly store: DesktopConnectorAttemptStore;
} {
  const bridge = new FakeBridge();
  const store = new DesktopConnectorAttemptStore({
    credentialsPath,
    installation: INSTALLATION,
    authnBaseUrl: AUTHN,
    credentials,
    keyring: () => keyring,
    platform,
  });
  registerConnectorAttemptIpc(bridge, new FakeWindows(ids, documents), store);
  registeredBridges.push(bridge);
  return { bridge, store };
}

async function invoke(
  bridge: FakeBridge,
  channel: string,
  document: FakeDocument,
  ...args: unknown[]
): Promise<unknown> {
  return bridge.invoke(channel, document, document.mainFrame, ...args);
}

async function tempCredentialsPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "connector-attempt-test-"));
  tempDirectories.push(directory);
  return join(directory, "credentials.json");
}

async function storedAttemptPath(credentialsPath: string): Promise<string> {
  const directory = join(credentialsPath, "..", "connector-returns");
  const files = await readdir(directory);
  expect(files).toHaveLength(1);
  const filename = files[0];
  if (filename === undefined) throw new Error("missing fake attempt file");
  return join(directory, filename);
}

/** Every entry beside the attempt record, as it is on disk, without following a link. */
async function snapshotDirectory(
  directory: string,
): Promise<Record<string, string>> {
  const snapshot: Record<string, string> = {};
  for (const name of (await readdir(directory)).sort()) {
    const path = join(directory, name);
    const entry = await lstat(path);
    const mode = (entry.mode & 0o777).toString(8);
    if (entry.isSymbolicLink()) {
      snapshot[name] = `symlink ${await readlink(path)}`;
    } else if (entry.isDirectory()) {
      snapshot[name] = `directory ${mode} ${(await readdir(path)).join(",")}`;
    } else {
      snapshot[name] = `file ${mode} ${await readFile(path, "utf8")}`;
    }
  }
  return snapshot;
}

const tempDirectories: string[] = [];

interface StoredAttemptFileFixture {
  readonly session: string;
  readonly storage: "keyring";
  readonly data: string;
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const bridge of registeredBridges.splice(0)) {
    for (const stop of bridge.disposeFns) stop();
  }
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("connector attempt storage IPC", () => {
  it("rejects strict extra fields with a fixed error that excludes the supplied value", async () => {
    const credentialsPath = await tempCredentialsPath();
    const credentials = new FakeCredentials(
      makeCredentials(SCOPE.familyId, "initial"),
    );
    const keyring = makeKeyring("gnome_libsecret");
    const documents = makeDocuments(["owner"]);
    const { bridge } = register(
      credentialsPath,
      credentials,
      keyring,
      "linux",
      ["owner"],
      documents,
    );
    const owner = documents.get("owner");
    if (owner === undefined) throw new Error("missing owner fixture");

    const privateValue = "recorded-fake-private-value";
    const rejected = await invoke(
      bridge,
      RunnerHostInvoke.connectorAttemptSave,
      owner,
      SCOPE,
      {
        ...makeRecord(
          "550e8400-e29b-41d4-a716-446655440000",
          Date.now() + 60_000,
        ),
        privateExtraField: privateValue,
      },
    ).then(
      () => null,
      (error: unknown) => error,
    );
    expect(rejected).toBeInstanceOf(Error);
    if (!(rejected instanceof Error))
      throw new Error("expected fixed storage refusal");
    expect(rejected.message).toBe("Connector attempt storage unavailable");
    expect(rejected.message).not.toContain(privateValue);

    const restore = await invoke(
      bridge,
      RunnerHostInvoke.connectorAttemptRestore,
      owner,
      SCOPE,
    );
    expect(restore).toEqual([]);
    expect(keyring.encryptString).not.toHaveBeenCalled();
  });

  it("encrypts across a reboot, retains the original owner and assigns only an orphan to MRU", async () => {
    const credentialsPath = await tempCredentialsPath();
    const credentials = new FakeCredentials(
      makeCredentials(SCOPE.familyId, "initial"),
    );
    const keyring = makeKeyring("gnome_libsecret");
    const originalDocuments = makeDocuments(["original", "orphan"]);
    const first = register(
      credentialsPath,
      credentials,
      keyring,
      "linux",
      ["orphan", "original"],
      originalDocuments,
    );
    const original = originalDocuments.get("original");
    const orphan = originalDocuments.get("orphan");
    if (original === undefined || orphan === undefined)
      throw new Error("missing owner fixture");
    const originalRecord = makeRecord(
      "550e8400-e29b-41d4-a716-446655440000",
      Date.now() + 600_000,
    );
    const orphanRecord = makeRecord(
      "2f1c7e10-6d75-4b83-b9f0-1e22a3c4d5e6",
      Date.now() + 600_000,
    );
    await invoke(
      first.bridge,
      RunnerHostInvoke.connectorAttemptSave,
      original,
      SCOPE,
      originalRecord,
    );
    await invoke(
      first.bridge,
      RunnerHostInvoke.connectorAttemptSave,
      orphan,
      SCOPE,
      orphanRecord,
    );

    const files = await readdir(
      join(credentialsPath, "..", "connector-returns"),
    );
    const disk = JSON.parse(
      await readFile(
        join(credentialsPath, "..", "connector-returns", files[0] ?? ""),
        "utf8",
      ),
    ) as { readonly storage: string; readonly data: string };
    expect(disk.storage).toBe("keyring");
    expect(disk.data).not.toContain(VERIFIER);
    expect(keyring.encryptString).toHaveBeenCalled();

    const rebootDocuments = makeDocuments(["mru", "original"]);
    const reboot = register(
      credentialsPath,
      credentials,
      keyring,
      "linux",
      ["mru", "original"],
      rebootDocuments,
    );
    const restoredOriginal = rebootDocuments.get("original");
    const restoredMru = rebootDocuments.get("mru");
    if (restoredOriginal === undefined || restoredMru === undefined)
      throw new Error("missing reboot fixture");

    await expect(
      invoke(
        reboot.bridge,
        RunnerHostInvoke.connectorAttemptRestore,
        restoredOriginal,
        SCOPE,
      ),
    ).resolves.toEqual([originalRecord]);
    await expect(
      invoke(
        reboot.bridge,
        RunnerHostInvoke.connectorAttemptRestore,
        restoredMru,
        SCOPE,
      ),
    ).resolves.toEqual([orphanRecord]);
    expect(keyring.decryptString).toHaveBeenCalled();
  });

  it("denies another window reads and mutations while preserving the recorded owner", async () => {
    const credentialsPath = await tempCredentialsPath();
    const credentials = new FakeCredentials(
      makeCredentials(SCOPE.familyId, "initial"),
    );
    const keyring = makeKeyring("gnome_libsecret");
    const documents = makeDocuments(["owner", "other"]);
    const { bridge } = register(
      credentialsPath,
      credentials,
      keyring,
      "linux",
      ["other", "owner"],
      documents,
    );
    const owner = documents.get("owner");
    const other = documents.get("other");
    if (owner === undefined || other === undefined)
      throw new Error("missing window fixture");
    const record = makeRecord(
      "550e8400-e29b-41d4-a716-446655440000",
      Date.now() + 600_000,
    );
    await invoke(
      bridge,
      RunnerHostInvoke.connectorAttemptSave,
      owner,
      SCOPE,
      record,
    );

    await expect(
      invoke(bridge, RunnerHostInvoke.connectorAttemptRestore, other, SCOPE),
    ).resolves.toEqual([]);
    await expect(
      invoke(
        bridge,
        RunnerHostInvoke.connectorAttemptRemove,
        other,
        SCOPE,
        record.attemptId,
      ),
    ).rejects.toThrow("Connector attempt storage unavailable");
    await expect(
      invoke(bridge, RunnerHostInvoke.connectorAttemptRestore, owner, SCOPE),
    ).resolves.toEqual([record]);
  });

  it("accepts a same-family credential refresh, rejects another family, and cleans up on credential removal", async () => {
    const credentialsPath = await tempCredentialsPath();
    const credentials = new FakeCredentials(
      makeCredentials(SCOPE.familyId, "initial"),
    );
    const keyring = makeKeyring("gnome_libsecret");
    const documents = makeDocuments(["owner"]);
    const { bridge } = register(
      credentialsPath,
      credentials,
      keyring,
      "linux",
      ["owner"],
      documents,
    );
    const owner = documents.get("owner");
    if (owner === undefined) throw new Error("missing owner fixture");
    const record = makeRecord(
      "550e8400-e29b-41d4-a716-446655440000",
      Date.now() + 600_000,
    );
    await invoke(
      bridge,
      RunnerHostInvoke.connectorAttemptSave,
      owner,
      SCOPE,
      record,
    );

    credentials.current = makeCredentials(SCOPE.familyId, "refreshed");
    await expect(
      invoke(bridge, RunnerHostInvoke.connectorAttemptRestore, owner, SCOPE),
    ).resolves.toEqual([record]);

    credentials.current = makeCredentials(
      "recorded-fake-other-family",
      "wrong-family",
    );
    await expect(
      invoke(bridge, RunnerHostInvoke.connectorAttemptRestore, owner, SCOPE),
    ).rejects.toThrow("Connector attempt storage unavailable");

    credentials.current = null;
    credentials.removed();
    await expect(
      invoke(bridge, RunnerHostInvoke.connectorAttemptRestore, owner, SCOPE),
    ).rejects.toThrow("Connector attempt storage unavailable");
    credentials.current = makeCredentials(
      SCOPE.familyId,
      "restored-after-logout",
    );
    await expect(
      invoke(bridge, RunnerHostInvoke.connectorAttemptRestore, owner, SCOPE),
    ).resolves.toEqual([]);
  });

  it("keeps expired attempts for the readback window, then removes them after 24 hours", async () => {
    let now = 1_900_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const credentialsPath = await tempCredentialsPath();
    const credentials = new FakeCredentials(
      makeCredentials(SCOPE.familyId, "initial"),
    );
    const keyring = makeKeyring("gnome_libsecret");
    const documents = makeDocuments(["owner"]);
    const { bridge } = register(
      credentialsPath,
      credentials,
      keyring,
      "linux",
      ["owner"],
      documents,
    );
    const owner = documents.get("owner");
    if (owner === undefined) throw new Error("missing owner fixture");
    const expiresAtMs = now + 1_000;
    const record = makeRecord(
      "550e8400-e29b-41d4-a716-446655440000",
      expiresAtMs,
    );
    await invoke(
      bridge,
      RunnerHostInvoke.connectorAttemptSave,
      owner,
      SCOPE,
      record,
    );

    now = expiresAtMs + 1;
    await expect(
      invoke(bridge, RunnerHostInvoke.connectorAttemptRestore, owner, SCOPE),
    ).resolves.toEqual([record]);
    now = expiresAtMs + 24 * 60 * 60 * 1000 + 1;
    await expect(
      invoke(bridge, RunnerHostInvoke.connectorAttemptRestore, owner, SCOPE),
    ).resolves.toEqual([]);
  });

  it.each(["basic_text", "unknown"] as const)(
    "uses private Linux storage with restrictive modes and no keyring calls for %s",
    async (backend) => {
      const credentialsPath = await tempCredentialsPath();
      const credentials = new FakeCredentials(
        makeCredentials(SCOPE.familyId, "initial"),
      );
      const keyring = makeKeyring(backend);
      const documents = makeDocuments(["owner"]);
      const { bridge } = register(
        credentialsPath,
        credentials,
        keyring,
        "linux",
        ["owner"],
        documents,
      );
      const owner = documents.get("owner");
      if (owner === undefined) throw new Error("missing owner fixture");
      const record = makeRecord(
        "550e8400-e29b-41d4-a716-446655440000",
        Date.now() + 600_000,
      );
      await invoke(
        bridge,
        RunnerHostInvoke.connectorAttemptSave,
        owner,
        SCOPE,
        record,
      );

      const directory = join(credentialsPath, "..", "connector-returns");
      const files = await readdir(directory);
      const file = join(directory, files[0] ?? "");
      const [directoryStat, fileStat, raw] = await Promise.all([
        stat(directory),
        stat(file),
        readFile(file, "utf8"),
      ]);
      expect(directoryStat.mode & 0o777).toBe(0o700);
      expect(fileStat.mode & 0o777).toBe(0o600);
      expect(JSON.parse(raw)).toMatchObject({ storage: "private" });
      expect(keyring.encryptString).not.toHaveBeenCalled();
      expect(keyring.decryptString).not.toHaveBeenCalled();
      expect(keyring.getSelectedStorageBackend).toHaveBeenCalled();
    },
  );

  it.each(["basic_text", "decrypt failure"] as const)(
    "preserves stranded encrypted data on passive operations and replaces it only for a fresh phase under %s",
    async (loss) => {
      const credentialsPath = await tempCredentialsPath();
      const credentials = new FakeCredentials(
        makeCredentials(SCOPE.familyId, "initial"),
      );
      const keyring = makeKeyring("gnome_libsecret");
      const documents = makeDocuments(["owner"]);
      const { bridge } = register(
        credentialsPath,
        credentials,
        keyring,
        "linux",
        ["owner"],
        documents,
      );
      const owner = documents.get("owner");
      if (owner === undefined) throw new Error("missing owner fixture");
      const initialRecord = makeRecord(
        "550e8400-e29b-41d4-a716-446655440000",
        Date.now() + 600_000,
      );
      await invoke(
        bridge,
        RunnerHostInvoke.connectorAttemptSave,
        owner,
        SCOPE,
        initialRecord,
      );
      const file = await storedAttemptPath(credentialsPath);
      const original = await readFile(file, "utf8");
      expect(JSON.parse(original)).toMatchObject({ storage: "keyring" });

      if (loss === "basic_text") {
        keyring.getSelectedStorageBackend.mockReturnValue("basic_text");
      } else {
        keyring.decryptString.mockImplementation(() => {
          throw new Error("fake decrypt failure");
        });
      }

      await expect(
        invoke(bridge, RunnerHostInvoke.connectorAttemptRestore, owner, SCOPE),
      ).rejects.toThrow("Connector attempt storage unavailable");
      expect(await readFile(file, "utf8")).toBe(original);
      const phaseUpdate = {
        ...initialRecord,
        phaseId: "550e8400-e29b-41d4-a716-446655440002",
      };
      await expect(
        invoke(
          bridge,
          RunnerHostInvoke.connectorAttemptSave,
          owner,
          SCOPE,
          phaseUpdate,
        ),
      ).rejects.toThrow("Connector attempt storage unavailable");
      expect(await readFile(file, "utf8")).toBe(original);

      const freshRecord = makeRecord(
        "2f1c7e10-6d75-4b83-b9f0-1e22a3c4d5e6",
        Date.now() + 600_000,
      );
      await expect(
        invoke(
          bridge,
          RunnerHostInvoke.connectorAttemptSave,
          owner,
          SCOPE,
          freshRecord,
        ),
      ).resolves.toBeUndefined();
      expect(await readFile(file, "utf8")).not.toBe(original);
      if (loss === "decrypt failure") {
        keyring.decryptString.mockImplementation(decryptFakeCiphertext);
      }
      await expect(
        invoke(bridge, RunnerHostInvoke.connectorAttemptRestore, owner, SCOPE),
      ).resolves.toEqual([freshRecord]);
    },
  );

  it("leaves stranded ciphertext intact when replacement encryption or private-directory I/O fails", async () => {
    const credentialsPath = await tempCredentialsPath();
    const credentials = new FakeCredentials(
      makeCredentials(SCOPE.familyId, "initial"),
    );
    const keyring = makeKeyring("gnome_libsecret");
    const documents = makeDocuments(["owner"]);
    const { bridge } = register(
      credentialsPath,
      credentials,
      keyring,
      "linux",
      ["owner"],
      documents,
    );
    const owner = documents.get("owner");
    if (owner === undefined) throw new Error("missing owner fixture");
    const initialRecord = makeRecord(
      "550e8400-e29b-41d4-a716-446655440000",
      Date.now() + 600_000,
    );
    await invoke(
      bridge,
      RunnerHostInvoke.connectorAttemptSave,
      owner,
      SCOPE,
      initialRecord,
    );
    const file = await storedAttemptPath(credentialsPath);
    const original = await readFile(file, "utf8");
    keyring.decryptString.mockImplementation(() => {
      throw new Error("fake decrypt failure");
    });
    keyring.encryptString.mockImplementation(() => {
      throw new Error("fake encryption failure");
    });
    const freshRecord = makeRecord(
      "2f1c7e10-6d75-4b83-b9f0-1e22a3c4d5e6",
      Date.now() + 600_000,
    );
    await expect(
      invoke(
        bridge,
        RunnerHostInvoke.connectorAttemptSave,
        owner,
        SCOPE,
        freshRecord,
      ),
    ).rejects.toThrow("Connector attempt storage unavailable");
    expect(await readFile(file, "utf8")).toBe(original);

    keyring.encryptString.mockImplementation((value: string) =>
      Buffer.from(`recorded-fake-ciphertext:${value}`),
    );
    const directory = dirname(file);
    await chmod(directory, 0o755);
    try {
      await expect(
        invoke(
          bridge,
          RunnerHostInvoke.connectorAttemptSave,
          owner,
          SCOPE,
          freshRecord,
        ),
      ).rejects.toThrow("Connector attempt storage unavailable");
      expect(await readFile(file, "utf8")).toBe(original);
    } finally {
      await chmod(directory, 0o700);
    }
  });

  it.each([
    {
      label: "non-JSON keyring plaintext",
      kind: "plaintext" as const,
      content: "recorded-fake-non-json-plaintext",
    },
    {
      label: "incompatible entry schema",
      kind: "plaintext" as const,
      content: JSON.stringify([
        { owner: "recorded-fake-owner", record: { unexpected: "fake" } },
      ]),
    },
    {
      label: "incompatible outer file envelope",
      kind: "outer" as const,
    },
  ])("preserves $label until a fresh save can replace it", async (fixture) => {
    const credentialsPath = await tempCredentialsPath();
    const credentials = new FakeCredentials(
      makeCredentials(SCOPE.familyId, "initial"),
    );
    const keyring = makeKeyring("gnome_libsecret");
    const documents = makeDocuments(["owner"]);
    const { bridge } = register(
      credentialsPath,
      credentials,
      keyring,
      "linux",
      ["owner"],
      documents,
    );
    const owner = documents.get("owner");
    if (owner === undefined) throw new Error("missing owner fixture");
    const initialRecord = makeRecord(
      "550e8400-e29b-41d4-a716-446655440000",
      Date.now() + 600_000,
    );
    await invoke(
      bridge,
      RunnerHostInvoke.connectorAttemptSave,
      owner,
      SCOPE,
      initialRecord,
    );
    const file = await storedAttemptPath(credentialsPath);
    const original = await readFile(file, "utf8");
    const envelope = JSON.parse(original) as StoredAttemptFileFixture;
    const corrupted =
      fixture.kind === "outer"
        ? JSON.stringify({ ...envelope, unexpectedField: "fake" })
        : JSON.stringify({
            ...envelope,
            data: keyring.encryptString(fixture.content).toString("base64"),
          });
    await writeFile(file, corrupted);
    await chmod(file, 0o600);

    const strandedBytes = await readFile(file, "utf8");
    await expect(
      invoke(bridge, RunnerHostInvoke.connectorAttemptRestore, owner, SCOPE),
    ).rejects.toThrow("Connector attempt storage unavailable");
    expect(await readFile(file, "utf8")).toBe(strandedBytes);
    const phaseUpdate = {
      ...initialRecord,
      phaseId: "550e8400-e29b-41d4-a716-446655440002",
    };
    await expect(
      invoke(
        bridge,
        RunnerHostInvoke.connectorAttemptSave,
        owner,
        SCOPE,
        phaseUpdate,
      ),
    ).rejects.toThrow("Connector attempt storage unavailable");
    expect(await readFile(file, "utf8")).toBe(strandedBytes);

    keyring.encryptString.mockImplementationOnce(() => {
      throw new Error("fake encryption failure");
    });
    const freshRecord = makeRecord(
      "2f1c7e10-6d75-4b83-b9f0-1e22a3c4d5e6",
      Date.now() + 600_000,
    );
    await expect(
      invoke(
        bridge,
        RunnerHostInvoke.connectorAttemptSave,
        owner,
        SCOPE,
        freshRecord,
      ),
    ).rejects.toThrow("Connector attempt storage unavailable");
    expect(await readFile(file, "utf8")).toBe(strandedBytes);

    await expect(
      invoke(
        bridge,
        RunnerHostInvoke.connectorAttemptSave,
        owner,
        SCOPE,
        freshRecord,
      ),
    ).resolves.toBeUndefined();
    expect(await readFile(file, "utf8")).not.toBe(strandedBytes);
    await expect(
      invoke(bridge, RunnerHostInvoke.connectorAttemptRestore, owner, SCOPE),
    ).resolves.toEqual([freshRecord]);
  });

  const unreadableRecordRows = [
    {
      label: "a group-readable record",
      posixOnly: true,
      replace: async (file: string) => {
        await chmod(file, 0o644);
      },
    },
    {
      label: "a symlink to the private record",
      posixOnly: true,
      replace: async (file: string) => {
        const target = `${file}.target`;
        await rename(file, target);
        await symlink(target, file);
      },
    },
    {
      label: "a directory in the record's place",
      posixOnly: false,
      replace: async (file: string) => {
        await rm(file);
        await mkdir(file, { mode: 0o700 });
      },
    },
  ] as const;

  for (const row of unreadableRecordRows) {
    it.skipIf(row.posixOnly && process.platform === "win32")(
      `refuses ${row.label} without reading, writing or replacing it`,
      async () => {
        const credentialsPath = await tempCredentialsPath();
        const credentials = new FakeCredentials(
          makeCredentials(SCOPE.familyId, "initial"),
        );
        const keyring = makeKeyring("gnome_libsecret");
        const documents = makeDocuments(["owner"]);
        const { bridge } = register(
          credentialsPath,
          credentials,
          keyring,
          "linux",
          ["owner"],
          documents,
        );
        const owner = documents.get("owner");
        if (owner === undefined) throw new Error("missing owner fixture");
        const initialRecord = makeRecord(
          "550e8400-e29b-41d4-a716-446655440000",
          Date.now() + 600_000,
        );
        await invoke(
          bridge,
          RunnerHostInvoke.connectorAttemptSave,
          owner,
          SCOPE,
          initialRecord,
        );
        const file = await storedAttemptPath(credentialsPath);
        await row.replace(file);
        const directory = dirname(file);
        const before = await snapshotDirectory(directory);
        const encrypted = keyring.encryptString.mock.calls.length;
        const decrypted = keyring.decryptString.mock.calls.length;

        await expect(
          invoke(
            bridge,
            RunnerHostInvoke.connectorAttemptRestore,
            owner,
            SCOPE,
          ),
        ).rejects.toThrow("Connector attempt storage unavailable");
        await expect(
          invoke(
            bridge,
            RunnerHostInvoke.connectorAttemptSave,
            owner,
            SCOPE,
            makeRecord(
              "2f1c7e10-6d75-4b83-b9f0-1e22a3c4d5e6",
              Date.now() + 600_000,
            ),
          ),
        ).rejects.toThrow("Connector attempt storage unavailable");
        await expect(
          invoke(
            bridge,
            RunnerHostInvoke.connectorAttemptRemove,
            owner,
            SCOPE,
            initialRecord.attemptId,
          ),
        ).rejects.toThrow("Connector attempt storage unavailable");

        expect(await snapshotDirectory(directory)).toEqual(before);
        expect(keyring.encryptString).toHaveBeenCalledTimes(encrypted);
        expect(keyring.decryptString).toHaveBeenCalledTimes(decrypted);
      },
    );
  }
});
