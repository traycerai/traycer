import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { SafeStorage } from "electron";
import { z } from "zod";
import {
  errorCode,
  writeJsonFileAtomic,
} from "@traycer/protocol/config/credentials-fs";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { readAccessTokenFamilyId } from "@traycer-clients/shared/auth/jwt-exp";
import {
  connectorAttemptRecordSchema,
  type ConnectorAttemptScope,
  type ConnectorAttemptRecord,
} from "@traycer-clients/shared/platform/connector-return";
import type { FileTokenStore } from "./file-token-store";

const READBACK_MS = 24 * 60 * 60 * 1000;
const entriesSchema = lazySchema(() =>
  z.array(
    z.strictObject({
      owner: z.string().min(1),
      record: connectorAttemptRecordSchema,
    }),
  ),
);
type Entries = z.infer<typeof entriesSchema>;
const fileSchema = lazySchema(() =>
  z.strictObject({
    session: z.string().regex(/^[0-9a-f]{64}$/),
    storage: z.enum(["keyring", "private"]),
    data: z.string(),
  }),
);

type Keyring = Pick<
  SafeStorage,
  | "isEncryptionAvailable"
  | "getSelectedStorageBackend"
  | "encryptString"
  | "decryptString"
>;
interface Options {
  readonly credentialsPath: string;
  readonly installation: string;
  readonly authnBaseUrl: string;
  readonly credentials: Pick<
    FileTokenStore,
    "getSettledSignIn" | "subscribe" | "onCredentialRemoved"
  >;
  readonly keyring: () => Keyring;
  readonly platform: NodeJS.Platform;
}

interface ConnectorAttemptWindow {
  readonly id: string;
  current(): boolean;
  windowIdsByRecency(): readonly string[];
}

type ConnectorAttemptOperation =
  | { readonly kind: "save"; readonly record: ConnectorAttemptRecord }
  | { readonly kind: "remove"; readonly attemptId: string }
  | { readonly kind: "restore" };

function fingerprint(parts: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function unavailable(): Error {
  return new Error("Connector attempt storage unavailable");
}

function parseStoredJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/**
 * Each Electron single-instance lock owns one file, including across dev slots
 * that share credentials. Only main ever reads the complete file.
 */
export class DesktopConnectorAttemptStore {
  private readonly path: string;
  private queue: Promise<void> = Promise.resolve();
  private cleanup: NodeJS.Timeout | undefined;
  private prune: (() => void) | null = null;

  constructor(private readonly options: Options) {
    const directory = join(
      dirname(options.credentialsPath),
      "connector-returns",
    );
    this.path = join(
      directory,
      fingerprint([options.installation, options.authnBaseUrl]),
    );
  }

  observe(): () => void {
    const prune = (): void => {
      void this.run(async () => {
        const stored = await this.readFile();
        if (stored === null) return;
        const session = await this.session();
        if (stored === "unreadable") {
          if (session === null) await rm(this.path, { force: true });
          return;
        }
        if (stored.session !== session) {
          await rm(this.path, { force: true });
          return;
        }
        const entries = this.decode(stored);
        if (entries === null) return;
        const active = this.live(entries);
        if (active.length !== entries.length)
          await this.write(stored.session, active);
        this.scheduleCleanup(active);
      }).catch(() => {
        // Unavailable credentials or keyring are not a logout. Every future
        // read independently checks session and expiry before releasing data.
      });
    };
    this.prune = prune;
    const stop = this.options.credentials.subscribe(prune);
    const stopRemoval = this.options.credentials.onCredentialRemoved(prune);
    prune();
    return () => {
      this.prune = null;
      clearTimeout(this.cleanup);
      stopRemoval();
      stop();
    };
  }

  // Disk hygiene while idle. The deadline is enforced at every read even
  // after suspension, a missed cleanup or a restart.
  private scheduleCleanup(entries: Entries): void {
    clearTimeout(this.cleanup);
    if (this.prune === null || entries.length === 0) return;
    const first = entries.reduce(
      (time, entry) => Math.min(time, entry.record.expiresAtMs),
      Infinity,
    );
    const delay = Math.min(
      2_147_483_647,
      Math.max(1, first + READBACK_MS - Date.now()),
    );
    this.cleanup = setTimeout(this.prune, delay);
    this.cleanup.unref();
  }

  private run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async session(): Promise<string | null> {
    const credentials = await this.options.credentials.getSettledSignIn();
    if (credentials === undefined) throw unavailable();
    if (credentials === null) return null;
    const family = readAccessTokenFamilyId(credentials.token);
    if (family === null) throw unavailable();
    return fingerprint([
      this.options.authnBaseUrl,
      credentials.user.id,
      family,
    ]);
  }

  private hasKeyring(): boolean {
    const storage = this.options.keyring();
    if (!storage.isEncryptionAvailable()) return false;
    if (this.options.platform !== "linux") return true;
    // The browser jar opts into Chromium's fixed Linux fallback key.
    const backend = storage.getSelectedStorageBackend();
    return backend !== "basic_text" && backend !== "unknown";
  }

  private async privateDirectory(): Promise<void> {
    const entry = await lstat(dirname(this.path));
    if (
      !entry.isDirectory() ||
      (this.options.platform !== "win32" && (entry.mode & 0o077) !== 0)
    )
      throw unavailable();
  }

  private checkRecord(entry: BigIntStats): void {
    if (
      !entry.isFile() ||
      (this.options.platform !== "win32" && (entry.mode & 0o077n) !== 0n)
    )
      throw unavailable();
  }

  private async readRecord(before: BigIntStats): Promise<string> {
    const flags =
      constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0);
    const handle = await open(this.path, flags);
    try {
      const actual = await handle.stat({ bigint: true });
      this.checkRecord(actual);
      if (actual.dev !== before.dev || actual.ino !== before.ino)
        throw unavailable();
      // Windows can follow a reparse point when opening a file.
      if (process.platform === "win32") {
        const current = await lstat(this.path, { bigint: true });
        if (
          !current.isFile() ||
          current.isSymbolicLink() ||
          current.dev !== actual.dev ||
          current.ino !== actual.ino
        )
          throw unavailable();
      }
      return await handle.readFile({ encoding: "utf8" });
    } finally {
      await handle.close();
    }
  }

  private async readFile(): Promise<
    z.infer<typeof fileSchema> | "unreadable" | null
  > {
    let before: BigIntStats;
    try {
      await this.privateDirectory();
      before = await lstat(this.path, { bigint: true });
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw unavailable();
    }
    this.checkRecord(before);
    // Once the record exists, even ENOENT opening or reading the handle must
    // abort the operation. Only successfully read bytes can be replaced.
    const raw = await this.readRecord(before).catch(() => {
      throw unavailable();
    });
    const parsed = fileSchema.safeParse(parseStoredJson(raw));
    return parsed.success ? parsed.data : "unreadable";
  }

  private decode(file: z.infer<typeof fileSchema>): Entries | null {
    let json = file.data;
    if (file.storage === "keyring") {
      if (!this.hasKeyring()) return null;
      try {
        json = this.options
          .keyring()
          .decryptString(Buffer.from(file.data, "base64"));
      } catch {
        return null;
      }
    }
    const parsed = entriesSchema.safeParse(parseStoredJson(json));
    return parsed.success ? parsed.data : null;
  }

  private live(entries: Entries): Entries {
    const now = Date.now();
    return entries.filter(
      ({ record }) => record.expiresAtMs + READBACK_MS > now,
    );
  }

  private async write(session: string, entries: Entries): Promise<void> {
    if (entries.length === 0) {
      await rm(this.path, { force: true });
      return;
    }
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    await this.privateDirectory();
    const json = JSON.stringify(entries);
    const encrypted = this.hasKeyring();
    await writeJsonFileAtomic(
      this.path,
      {
        session,
        storage: encrypted ? "keyring" : "private",
        data: encrypted
          ? this.options.keyring().encryptString(json).toString("base64")
          : json,
      },
      0o600,
    );
  }

  apply(
    window: ConnectorAttemptWindow,
    scope: ConnectorAttemptScope,
    operation: ConnectorAttemptOperation,
  ): Promise<readonly ConnectorAttemptRecord[]> {
    return this.run(async () => {
      const session = fingerprint([
        this.options.authnBaseUrl,
        scope.userId,
        scope.familyId,
      ]);
      const check = async (): Promise<void> => {
        if ((await this.session()) !== session || !window.current())
          throw unavailable();
      };
      await check();
      const stored = await this.readFile();
      const staleSession =
        stored !== null &&
        stored !== "unreadable" &&
        stored.session !== session;
      const decoded =
        stored === "unreadable"
          ? null
          : stored === null || staleSession
            ? []
            : this.decode(stored);
      // A key reset or incompatible file format may strand the old data.
      // Only a fresh Connect can replace it under the current sign-in.
      if (
        decoded === null &&
        (operation.kind !== "save" || operation.record.phaseId !== null)
      )
        throw unavailable();
      const all = decoded ?? [];
      const entries = this.live(all);
      let changed = entries.length !== all.length || staleSession;
      await check();
      if (operation.kind === "restore") {
        const live = window.windowIdsByRecency();
        // The original window wins on a cold restore. Orphans are assigned
        // once, even when a different window is first to finish hydration.
        for (const entry of entries) {
          if (!live.includes(entry.owner)) {
            entry.owner = live[0] ?? window.id;
            changed = true;
          }
        }
      } else {
        const id =
          operation.kind === "save"
            ? operation.record.attemptId
            : operation.attemptId;
        const index = entries.findIndex(
          ({ record }) => record.attemptId === id,
        );
        const previous = entries[index];
        if (previous !== undefined && previous.owner !== window.id)
          throw unavailable();
        if (operation.kind === "save") {
          const record = operation.record;
          if (
            record.expiresAtMs + READBACK_MS <= Date.now() ||
            (previous !== undefined &&
              previous.record.verifier !== record.verifier)
          )
            throw unavailable();
          if (previous !== undefined) entries.splice(index, 1);
          entries.push({ owner: window.id, record });
          changed = true;
        } else if (previous !== undefined) {
          entries.splice(index, 1);
          changed = true;
        }
      }
      if (changed) await this.write(session, entries);
      this.scheduleCleanup(entries);
      await check();
      return operation.kind === "restore"
        ? this.live(entries)
            .filter((entry) => entry.owner === window.id)
            .map((entry) => entry.record)
        : [];
    }).catch(() => {
      throw unavailable();
    });
  }
}
