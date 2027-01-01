// Node only. A release client must never guess which installation a refusal
// refers to. Use only this slot's own protected pause. Only an explicit team attempt selects team repair.
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, lstat, rename, unlink, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { registrationRevisionSchema } from "@traycer/protocol/framework/host-registration";
import type { StoredCredentials } from "@traycer/protocol/config/credentials";
import type { ObservableCredentialsMutationStore } from "@traycer/protocol/config/credentials-mutation";

const marker = lazySchema(() =>
  z.object({
    version: z.literal(1),
    reason: z.literal("refresh-rejected"),
    since: z.string().min(1),
    superseded: z
      .object({
        hostId: z.uuid(),
        ownerId: z.string().min(1),
        teamAttemptId: z.uuid().optional(),
        kind: z.enum(["replaced", "damaged"]).optional(),
        revision: registrationRevisionSchema.nullable().optional(),
      })
      .refine((scope) =>
        scope.revision === null
          ? scope.kind === "replaced"
          : scope.kind === "damaged" || scope.revision !== undefined,
      ),
  }),
);
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export type PersonalTakeover = {
  readonly request: {
    hostId: string;
    purpose: "personal" | "team";
    attemptId: string;
  };
  readonly ownerId: string;
  readonly directory: string;
  readonly pause: string;
  readonly tenure: string;
};

async function observe(directory: string) {
  const path = join(directory, "needs-reauth.json");
  const file = await open(
    path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const entry = await file.stat({ bigint: true });
    if (
      !entry.isFile() ||
      entry.size > 65536n ||
      (process.platform !== "win32" && (entry.mode & 0o077n) !== 0n)
    )
      return null;
    // Windows lacks O_NOFOLLOW. Check the name itself on every platform.
    const named = await lstat(path, { bigint: true });
    if (!named.isFile() || entry.dev !== named.dev || entry.ino !== named.ino)
      return null;
    const raw = await file.readFile("utf8");
    const parsed = marker.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    const scope = parsed.data.superseded;
    if (scope.teamAttemptId && !z.uuid().safeParse(scope.ownerId).success)
      return null;
    const parent = await lstat(directory, { bigint: true });
    if (!parent.isDirectory()) return null;
    const receipt = await readFile(
      join(directory, "enrollment.json"),
      "utf8",
    ).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return null;
      throw error;
    });
    if (receipt !== null) {
      const record: unknown = JSON.parse(receipt);
      if (
        !record ||
        typeof record !== "object" ||
        !("hostId" in record) ||
        record.hostId !== parsed.data.superseded.hostId ||
        ("ownerKind" in record &&
          record.ownerKind === "team" &&
          (!scope.teamAttemptId ||
            ("ownerId" in record && record.ownerId !== scope.ownerId)))
      )
        return null;
    }
    for (const name of ["team-install-token", "deprovision-pending.json"]) {
      try {
        await lstat(join(directory, name));
        return null;
      } catch (error) {
        if (!(
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        ))
          return null;
      }
    }
    return {
      ...parsed.data.superseded,
      pause: digest(raw),
      tenure: [
        parent.dev,
        parent.ino,
        entry.dev,
        entry.ino,
        entry.mtimeNs,
      ].join("/"),
    };
  } finally {
    await file.close();
  }
}

export async function personalTakeoverFor(
  enrollment: string,
): Promise<PersonalTakeover | null> {
  const directory = dirname(enrollment);
  const scope = await observe(directory).catch(() => null);
  if (!scope) return null;
  return {
    directory,
    pause: scope.pause,
    tenure: scope.tenure,
    ownerId: scope.ownerId,
    request: {
      hostId: scope.hostId,
      purpose: scope.teamAttemptId ? "team" : "personal",
      attemptId: randomUUID(),
    },
  };
}

export function signInPairFingerprint(pair: {
  token: string;
  refreshToken: string;
}): string {
  return digest(JSON.stringify([pair.token, pair.refreshToken]));
}

/** Call only after interactive acceptance. A WAL repair can make a failed
 * sign-in readable, but must never create consent. */
export async function confirmPersonalTakeover(
  scope: PersonalTakeover,
  intentId: string,
  token: string,
  pairFingerprint: string,
  store: Pick<ObservableCredentialsMutationStore, "withCommittedLogin">,
  current: () => boolean,
): Promise<boolean> {
  const staged = await preparePersonalTakeover(
    scope,
    intentId,
    token,
    pairFingerprint,
  );
  try {
    let published = false;
    await store.withCommittedLogin(async (credentials) => {
      published = await staged.publish(credentials, current);
    });
    return published;
  } finally {
    await staged.dispose();
  }
}

/** Stage before taking the credentials lock. Only its committed reader or
 * the sign-in's successful save observer may publish while holding it. */
export async function preparePersonalTakeover(
  scope: PersonalTakeover,
  intentId: string,
  token: string,
  pairFingerprint: string,
) {
  const target = join(scope.directory, "host-takeover.json");
  const tmp = target + "." + scope.request.attemptId + ".tmp";
  const file = await open(tmp, "wx", 0o600);
  try {
    try {
      await file.writeFile(
        JSON.stringify({
          attemptId: scope.request.attemptId,
          intentId,
          pause: scope.pause,
          slot: digest(dirname(scope.directory)),
          login: digest(token),
          ...(scope.request.purpose === "team" && { teamId: scope.ownerId }),
        }),
      );
      await file.sync();
    } finally {
      await file.close();
    }
  } catch (error) {
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
  return {
    dispose: () => unlink(tmp).catch(() => undefined),
    async publish(credentials: StoredCredentials, current: () => boolean) {
      if (
        (scope.request.purpose === "personal" &&
          credentials.user.id !== scope.ownerId) ||
        credentials.token !== token ||
        signInPairFingerprint(credentials) !== pairFingerprint
      )
        return false;
      const pause = await observe(scope.directory);
      if (
        pause?.pause !== scope.pause ||
        pause.tenure !== scope.tenure ||
        pause.hostId !== scope.request.hostId ||
        pause.ownerId !== scope.ownerId ||
        (scope.request.purpose === "team") !== !!pause.teamAttemptId ||
        !current()
      )
        return false;
      await rename(tmp, target);
      return true;
    },
  };
}
