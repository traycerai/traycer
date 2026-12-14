import { app, safeStorage } from "electron";
import {
  createHash,
  createPrivateKey,
  generateKeyPairSync,
  sign as cryptoSign,
} from "node:crypto";
import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  open,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import {
  canonicalDesktopIdentityAttestBytes,
  canonicalHybridDesktopIdentityAttestBytes,
} from "@traycer/protocol/host/browser/contracts";
import {
  generateMlDsa65KeyPair,
  ML_DSA_65_PUBLIC_KEY_BYTES,
  ML_DSA_65_SECRET_KEY_BYTES,
  signMlDsa65,
  verifyMlDsa65,
} from "@traycer/protocol/crypto/ml-dsa65";
import { describeLogError, log } from "../../app/logger";
import { createJsonFileStore } from "../../app/json-file-store";
import { isKeystoreAvailable } from "./browser-saved-logins";
import { syncDirectory } from "../../app/durable-file-write";

/**
 * This installation's browser identity (browser-security-hardening H09): one
 * Ed25519 keypair whose private half `safeStorage` wraps, and which is the
 * whole basis on which a host decides that the connection in front of it is a
 * master-jar desktop rather than a script holding the CLI credentials file.
 *
 * The private key never leaves this process: the renderer gets one IPC method
 * that returns a signature, never a key. After H10 moves the jar plane into
 * main, even that hop disappears.
 *
 * Minted lazily, on the first challenge. A machine with no keystore still gets
 * an identity, with the private half written in the CLEAR and the attestation
 * declaring `jarEligible: false` - see {@link attestDesktopIdentity}. The
 * store-key wrap still refuses on such a machine, and it is that refusal, not
 * the absence of a key, that keeps the host's encrypted slice sealed.
 */
const DESKTOP_IDENTITY_FILE_NAME = "browser-desktop-identity.json";
const recordSchema = z.strictObject({
  version: z.literal(1),
  /**
   * A stable label for this install's keystore slot. It is NOT signed: the host
   * uses it only to replace this machine's entry during a `local-ws`
   * enrollment, a lane that already requires a socket on the host's machine.
   */
  keystoreId: z.string(),
  /** Ed25519 SPKI DER, base64 - what goes on the wire. */
  publicKey: z.string(),
  /** `safeStorage.encryptString(pkcs8 der base64)`, base64. */
  wrappedPrivateKey: z.string(),
  /**
   * Was {@link wrappedPrivateKey} wrapped by the platform keystore, or is it
   * the pkcs8 base64 in the clear?
   *
   * `.default(true)` reads a record written before this field existed: those
   * were only ever minted on an encrypting keystore, so `true` is the honest
   * answer for them rather than a migration guess.
   */
  encrypted: z.boolean().default(true),
});
type DesktopIdentityRecord = z.infer<typeof recordSchema>;

const hybridRecordSchema = z.strictObject({
  version: z.literal(1),
  classicalPublicKey: z.string(),
  publicKey: z.base64().length(2604),
  wrappedPrivateKey: z.string(),
  encrypted: z.boolean(),
});
type HybridIdentityRecord = z.infer<typeof hybridRecordSchema>;

/** What the host's `desktopIdentityAttest` frame carries. */
export type DesktopIdentityAttestation = {
  readonly publicKey: string;
  readonly keystoreId: string;
  readonly signature: string;
  /**
   * May this machine hold the host's encrypted primary-profile slice?
   *
   * `false` when this machine has no keystore to keep the store key under,
   * which is the store-key wrap's own refusal. It is CLIENT-DECLARED and can
   * only ever downgrade the declarer: the host reads it as an extra condition
   * on the jar grant, never as one that grants anything.
   */
  readonly jarEligible: boolean;
};

export type DesktopHybridIdentityAttestation = DesktopIdentityAttestation & {
  readonly mlDsaPublicKey: string;
  readonly mlDsaSignature: string;
};

/**
 * The load, memoised as a PROMISE rather than as its result: two hosts - a
 * co-located one and a relay one - can challenge this desktop in the same tick,
 * and memoising only the settled record would let both find nothing, both mint,
 * and the second write win. Each host would then hold a different key for one
 * machine, and the loser would be refused over the relay for good.
 */
let identity: Promise<DesktopIdentityRecord | null> | null = null;
let hybridIdentity: Promise<HybridIdentityRecord | null> | null = null;

type HybridDirectorySyncFlight = {
  readonly load: Promise<HybridIdentityRecord | null>;
  readonly promise: Promise<void>;
};

let hybridDirectorySync: HybridDirectorySyncFlight | null = null;

export function browserDesktopIdentityFilePath(): string {
  return join(app.getPath("userData"), DESKTOP_IDENTITY_FILE_NAME);
}

export function browserDesktopHybridIdentityFilePath(
  classicalPublicKey: string,
): string {
  const fingerprint = createHash("sha256")
    .update(classicalPublicKey)
    .digest("hex");
  // Only the current key's sidecar is read; older identities' sealed sidecars
  // remain for any process still holding those identities.
  return join(
    app.getPath("userData"),
    `browser-desktop-hybrid-identity-${fingerprint}.json`,
  );
}

/** Bound identity reads and refuse nonregular or replaced directory entries. */
const MAX_IDENTITY_FILE_BYTES = 128 * 1024;
type IdentityFileRead =
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "data"; readonly value: unknown };

async function openCheckedIdentityFile(
  path: string,
  before: Stats,
  access: number,
): Promise<FileHandle> {
  if (!before.isFile())
    throw new Error("identity record is not a regular file");
  const flags =
    access |
    (process.platform === "win32"
      ? 0
      : (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  const handle = await open(path, flags);
  try {
    const actual = await handle.stat();
    if (
      !actual.isFile() ||
      actual.dev !== before.dev ||
      actual.ino !== before.ino
    )
      throw new Error("identity record changed during open");
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function readIdentityFile(path: string): Promise<IdentityFileRead> {
  let before: Stats;
  try {
    before = await lstat(path);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? error.code
        : null;
    return code === "ENOENT" ? { kind: "missing" } : { kind: "unreadable" };
  }
  let handle: FileHandle | null = null;
  try {
    handle = await openCheckedIdentityFile(path, before, constants.O_RDONLY);
    const bytes = Buffer.alloc(MAX_IDENTITY_FILE_BYTES + 1);
    let used = 0;
    while (used < bytes.length) {
      const read = await handle.read(bytes, used, bytes.length - used, used);
      if (read.bytesRead === 0) break;
      used += read.bytesRead;
    }
    if (used > MAX_IDENTITY_FILE_BYTES) return { kind: "unreadable" };
    return {
      kind: "data",
      value: JSON.parse(bytes.subarray(0, used).toString("utf8")),
    };
  } catch {
    return { kind: "unreadable" };
  } finally {
    await handle?.close();
  }
}

/** Publish without ever replacing an entry that appeared after the read. */
async function publishIdentityIfAbsent(
  path: string,
  record: unknown,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(record, null, 2), "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(temporary, path);
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? error.code
          : null;
      if (
        code !== "EPERM" &&
        code !== "ENOTSUP" &&
        code !== "EXDEV" &&
        code !== "ENOSYS" &&
        code !== "EISDIR"
      )
        throw error;
      // Some supported filesystems cannot link. Preserve the existing atomic
      // store path there; it cannot exclude a concurrent entry after this check.
      if ((await readIdentityFile(path)).kind !== "missing") throw error;
      await createJsonFileStore<unknown>(
        path,
        null,
        (value) => value,
      ).saveStrict(record);
      return;
    }
    await unlink(temporary);
    await syncDirectory(dirname(path));
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

/**
 * The record on disk, minting one on first use. `null` whenever this machine
 * cannot hold a private key safely - the refusal and the wrap refusal are one
 * cause, so there is no second rule to keep in step.
 */
function loadOrMintIdentity(): Promise<DesktopIdentityRecord | null> {
  // Neither a refusal nor a REJECTION is memoised: a null answer clears the
  // memo so a later challenge can still mint, and a throw - a userData that
  // was read-only for one moment - clears it for the same reason. A rejected
  // promise left in place would refuse this installation an identity for the
  // rest of the process's life.
  identity ??= mintIdentity().then(
    (record) => {
      if (record === null) identity = null;
      return record;
    },
    (cause: unknown) => {
      identity = null;
      throw cause;
    },
  );
  return identity;
}

/**
 * The keypair, minted on whatever protection this machine can offer.
 *
 * The keystore wraps the private half - on a Linux desktop with no keyring,
 * under `safeStorage`'s fixed `basic_text` key, as Chrome keeps cookies there.
 * A machine with no keystore at all gets a DURABLE keypair stored in the clear
 * instead of no identity at all. That is the H09 amendment (V-9): tying placement to the
 * wrapped key meant such a machine could not be given a native tab at all,
 * because the host has nothing to place a session on until something attests.
 * What the plaintext key buys is exactly placement; the attestation says
 * `jarEligible: false`, so the host still never hands it the encrypted slice.
 *
 * `null` only when the keystore claims it can encrypt and then fails to.
 */
async function mintIdentity(): Promise<DesktopIdentityRecord | null> {
  const file = await readIdentityFile(browserDesktopIdentityFilePath());
  if (file.kind === "data")
    return recordSchema.safeParse(file.value).data ?? null;
  // A present but unreadable record is not authority to mint another key.
  if (file.kind !== "missing") {
    log.warn(
      "[browser-view] a desktop identity file exists but could not be read; refusing to mint over it",
    );
    return null;
  }
  const encrypted = isKeystoreAvailable();
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pkcs8Base64 = privateKey
    .export({ format: "der", type: "pkcs8" })
    .toString("base64");
  const wrappedPrivateKey = encrypted
    ? wrapPrivateKey(pkcs8Base64)
    : pkcs8Base64;
  if (wrappedPrivateKey === null) return null;
  if (!encrypted) {
    log.warn(
      "[browser-view] minting a desktop identity with its key in the clear: this machine has no keystore",
    );
  }
  const record: DesktopIdentityRecord = {
    version: 1,
    keystoreId: randomUUID(),
    publicKey: publicKey
      .export({ format: "der", type: "spki" })
      .toString("base64"),
    wrappedPrivateKey,
    encrypted,
  };
  // Durable first: an identity that attested but was never written would be
  // re-minted on the next launch, and the host would refuse the new key over
  // the relay for the rest of that host's life.
  const path = browserDesktopIdentityFilePath();
  try {
    await publishIdentityIfAbsent(path, record);
  } catch (error) {
    if (
      typeof error !== "object" ||
      error === null ||
      !("code" in error) ||
      error.code !== "EEXIST"
    )
      throw error;
    const published = await readIdentityFile(path);
    if (published.kind !== "data") return null;
    return recordSchema.safeParse(published.value).data ?? null;
  }
  log.info("[browser-view] minted this installation's browser identity");
  return record;
}

function wrapPrivateKey(pkcs8Base64: string): string | null {
  try {
    return safeStorage.encryptString(pkcs8Base64).toString("base64");
  } catch (error) {
    log.warn("[browser-view] desktop identity key wrap failed", {
      error: describeLogError(error),
    });
    return null;
  }
}

/**
 * Answers one `desktopIdentityChallenge`. `null` means this machine has no
 * identity and will not get one - the host then leaves this connection off the
 * jar plane, and everything else about the session keeps working.
 *
 * `jarEligible` is the second answer: whether the keystore can keep the store
 * key now, however this identity's own key was stored. A machine with no
 * keystore is placeable, and not a place to put the user's cookies; one whose
 * identity was minted in the clear before its keyring-less keystore was
 * accepted is both.
 */
export async function attestDesktopIdentity(input: {
  readonly hostId: string;
  readonly nonce: string;
}): Promise<DesktopIdentityAttestation | null> {
  const record = await loadOrMintIdentity();
  if (record === null) return null;
  try {
    const pkcs8Base64 = record.encrypted
      ? safeStorage.decryptString(
          Buffer.from(record.wrappedPrivateKey, "base64"),
        )
      : record.wrappedPrivateKey;
    const signature = cryptoSign(
      null,
      canonicalDesktopIdentityAttestBytes({
        hostId: input.hostId,
        nonce: input.nonce,
        publicKey: record.publicKey,
      }),
      createPrivateKey({
        key: Buffer.from(pkcs8Base64, "base64"),
        format: "der",
        type: "pkcs8",
      }),
    ).toString("base64");
    return {
      publicKey: record.publicKey,
      keystoreId: record.keystoreId,
      signature,
      jarEligible: isKeystoreAvailable(),
    };
  } catch (error) {
    log.warn("[browser-view] desktop identity attestation failed", {
      error: describeLogError(error),
    });
    return null;
  }
}

function canonicalBase64(value: string, bytes: number): Buffer | null {
  const decoded = Buffer.from(value, "base64");
  return decoded.length === bytes && decoded.toString("base64") === value
    ? decoded
    : null;
}

function clearHybridDirectorySyncIf(
  expected: Promise<HybridIdentityRecord | null> | null,
): void {
  if (expected !== null && hybridDirectorySync?.load === expected) {
    hybridDirectorySync = null;
  }
}

/** Clear the module-global hybrid memo only when it still holds the failing promise. */
function clearHybridIdentityIf(
  expected: Promise<HybridIdentityRecord | null> | null,
): void {
  if (expected !== null && hybridIdentity === expected) {
    hybridIdentity = null;
  }
  clearHybridDirectorySyncIf(expected);
}

/** One userData directory sync per in-flight hybrid load; retries start a new sync. */
async function awaitHybridDirectoryDurable(
  load: Promise<HybridIdentityRecord | null>,
): Promise<void> {
  if (hybridDirectorySync === null || hybridDirectorySync.load !== load) {
    const bound = load;
    const promise = syncDirectory(app.getPath("userData")).catch(
      (error: unknown) => {
        if (hybridDirectorySync?.load === bound) {
          hybridDirectorySync = null;
        }
        throw error;
      },
    );
    hybridDirectorySync = { load: bound, promise };
  }
  await hybridDirectorySync.promise;
}

async function loadOrMintHybridIdentity(
  classical: DesktopIdentityRecord,
): Promise<HybridIdentityRecord | null> {
  const classicalPublicKey = classical.publicKey;
  let loaded: Promise<HybridIdentityRecord | null> | null = null;
  loaded = hybridIdentity ??= (async () => {
    const path = browserDesktopHybridIdentityFilePath(classicalPublicKey);
    const file = await readIdentityFile(path);
    if (file.kind === "data") {
      const record = hybridRecordSchema.safeParse(file.value).data ?? null;
      return record?.classicalPublicKey === classicalPublicKey &&
        (!classical.encrypted || record.encrypted)
        ? record
        : null;
    }
    if (file.kind !== "missing") return null;
    const encrypted = isKeystoreAvailable();
    if (classical.encrypted && !encrypted) return null;
    const pair = generateMlDsa65KeyPair();
    const secret = Buffer.from(pair.secretKey).toString("base64");
    let wrappedPrivateKey = secret;
    if (encrypted) {
      try {
        wrappedPrivateKey = safeStorage
          .encryptString(secret)
          .toString("base64");
      } catch {
        log.warn("[browser-view] hybrid desktop identity key wrap failed");
        return null;
      }
    }
    const record: HybridIdentityRecord = {
      version: 1,
      classicalPublicKey,
      publicKey: Buffer.from(pair.publicKey).toString("base64"),
      wrappedPrivateKey,
      encrypted,
    };
    try {
      await publishIdentityIfAbsent(path, record);
      return record;
    } catch (error) {
      if (
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        error.code !== "EEXIST"
      )
        throw error;
      const published = await readIdentityFile(path);
      if (published.kind !== "data") return null;
      const winner = hybridRecordSchema.safeParse(published.value).data ?? null;
      return winner?.classicalPublicKey === classicalPublicKey &&
        (!classical.encrypted || winner.encrypted)
        ? winner
        : null;
    }
  })().then(
    (record) => {
      if (record === null) clearHybridIdentityIf(loaded);
      return record;
    },
    (error: unknown) => {
      clearHybridIdentityIf(loaded);
      throw error;
    },
  );
  const record = await loaded;
  if (
    record?.classicalPublicKey === classicalPublicKey &&
    (!classical.encrypted || record.encrypted)
  ) {
    return record;
  }
  clearHybridIdentityIf(loaded);
  return null;
}

/** Sign the same host-bound challenge with the persisted classical and PQ keys. */
export async function attestHybridDesktopIdentity(input: {
  readonly hostId: string;
  readonly nonce: string;
}): Promise<DesktopHybridIdentityAttestation | null> {
  let failingHybrid: Promise<HybridIdentityRecord | null> | null = null;
  try {
    const classical = await loadOrMintIdentity();
    if (classical === null) return null;
    const privateText = classical.encrypted
      ? safeStorage.decryptString(
          Buffer.from(classical.wrappedPrivateKey, "base64"),
        )
      : classical.wrappedPrivateKey;
    const privateKey = createPrivateKey({
      key: Buffer.from(privateText, "base64"),
      format: "der",
      type: "pkcs8",
    });
    const hybridLoad = loadOrMintHybridIdentity(classical);
    const hybridSource = hybridIdentity;
    const hybrid = await hybridLoad;
    if (hybrid === null) return null;
    failingHybrid = hybridSource;
    const publicKey = canonicalBase64(
      hybrid.publicKey,
      ML_DSA_65_PUBLIC_KEY_BYTES,
    );
    const secretText = hybrid.encrypted
      ? safeStorage.decryptString(
          Buffer.from(hybrid.wrappedPrivateKey, "base64"),
        )
      : hybrid.wrappedPrivateKey;
    const secretKey = canonicalBase64(secretText, ML_DSA_65_SECRET_KEY_BYTES);
    if (publicKey === null || secretKey === null) {
      clearHybridIdentityIf(hybridSource);
      return null;
    }
    failingHybrid = null;

    // A published sidecar may be visible before its directory entry is durable.
    if (hybridSource === null) return null;
    await awaitHybridDirectoryDurable(hybridSource);

    failingHybrid = hybridSource;
    const bytes = canonicalHybridDesktopIdentityAttestBytes({
      ...input,
      publicKey: classical.publicKey,
      mlDsaPublicKey: hybrid.publicKey,
    });
    const pqSignature = signMlDsa65(bytes, Uint8Array.from(secretKey));
    if (!verifyMlDsa65(pqSignature, bytes, Uint8Array.from(publicKey))) {
      clearHybridIdentityIf(hybridSource);
      return null;
    }
    failingHybrid = null;
    const signature = cryptoSign(null, bytes, privateKey).toString("base64");
    return {
      publicKey: classical.publicKey,
      keystoreId: classical.keystoreId,
      signature,
      jarEligible: isKeystoreAvailable(),
      mlDsaPublicKey: hybrid.publicKey,
      mlDsaSignature: Buffer.from(pqSignature).toString("base64"),
    };
  } catch (error) {
    clearHybridIdentityIf(failingHybrid);
    log.warn("[browser-view] hybrid desktop identity attestation failed", {
      error: describeLogError(error),
    });
    return null;
  }
}

/** TEST-TEARDOWN ONLY: the memo above is module-global state. */
export function resetDesktopIdentityForTests(): void {
  identity = null;
  hybridIdentity = null;
  hybridDirectorySync = null;
}
