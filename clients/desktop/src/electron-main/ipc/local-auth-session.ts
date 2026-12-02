import { RunnerHostInvoke } from "../../ipc-contracts/ipc-channels";
import type { StoredCredentials } from "../../ipc-contracts/auth-types";
import type {
  DesktopLocalAuthSessionRestoreResult,
  DesktopProvisionalAvatar,
} from "../../ipc-contracts/window-types";
import { log } from "../app/logger";
import { parseTokenRotateExpected } from "./ipc-parsers";
import type { DesktopAuthSession } from "../auth/desktop-auth-session";
import type { FileTokenStore } from "../auth/file-token-store";

const MAX_LOCAL_RESTORE_READS = 3;

function readProvisionalAvatar(
  input: unknown,
): DesktopProvisionalAvatar | null | undefined {
  if (
    input === null ||
    typeof input !== "object" ||
    !("provisionalAvatar" in input)
  )
    return undefined;
  const avatar = input.provisionalAvatar;
  if (avatar === null) return null;
  if (
    typeof avatar !== "object" ||
    !("userName" in avatar) ||
    typeof avatar.userName !== "string" ||
    !("avatarUrl" in avatar) ||
    (avatar.avatarUrl !== null && typeof avatar.avatarUrl !== "string")
  )
    return undefined;
  return { userName: avatar.userName, avatarUrl: avatar.avatarUrl };
}

interface LocalAuthRestoreBridge {
  readonly authSession: Pick<
    DesktopAuthSession,
    "beginLocalSet" | "setLocal" | "settleSet"
  >;
  readonly authTokenStore: Pick<FileTokenStore, "get" | "subscribe">;
  readonly disposeFns: Array<() => void>;
  handleInvoke(
    channel: string,
    handler: (event: unknown, ...args: unknown[]) => unknown,
  ): void;
}

/**
 * An unverified renderer can use the local host, but cannot vouch for an
 * account to main. Restore from main's credentials store, requiring the pair
 * this window actually holds. A cached avatar is display-only and travels
 * with that exact pair. The local restore grants no cloud authorization.
 */
export function registerLocalAuthSessionRestore(
  bridge: LocalAuthRestoreBridge,
): void {
  let storeRevision = 0;
  bridge.disposeFns.push(
    bridge.authTokenStore.subscribe(() => {
      storeRevision += 1;
    }),
  );
  bridge.handleInvoke(
    RunnerHostInvoke.authSessionRestoreLocal,
    async (
      _event,
      input: unknown,
    ): Promise<DesktopLocalAuthSessionRestoreResult> => {
      const expected = parseTokenRotateExpected(input);
      const provisionalAvatar = readProvisionalAvatar(input);
      const generation = bridge.authSession.beginLocalSet(expected.token);
      const restore =
        async (): Promise<DesktopLocalAuthSessionRestoreResult> => {
          for (
            let attempt = 0;
            attempt < MAX_LOCAL_RESTORE_READS;
            attempt += 1
          ) {
            const revision = storeRevision;
            let stored: StoredCredentials | null;
            try {
              stored = await bridge.authTokenStore.get();
            } catch {
              log.warn("[auth] could not read the stored local session");
              return "unavailable";
            }
            // Watcher hints may repeat the same pair. Re-read an invalidated
            // answer: dropping it silently could strand main on signed-out with
            // no later renderer transition to retry. A real deletion or rotation
            // is rejected once observed; continuous churn is surfaced as a fault.
            if (revision !== storeRevision) continue;
            if (
              stored === null ||
              stored.token.length === 0 ||
              stored.token !== expected.token ||
              stored.user.id !== expected.userId
            ) {
              return "superseded";
            }
            const restored = bridge.authSession.setLocal(
              {
                status: "unverified",
                token: stored.token,
                profile: {
                  userId: stored.user.id,
                  userName: stored.user.name,
                  email: stored.user.email,
                  ...(provisionalAvatar === undefined
                    ? {}
                    : { provisionalAvatar }),
                },
                credentialVersion: 0,
              },
              generation,
            );
            return restored ? "restored" : "superseded";
          }
          return "unavailable";
        };
      // Every way out settles the read, so a removed bearer's fence can be
      // released once no read begun before the removal is outstanding.
      try {
        return await restore();
      } finally {
        bridge.authSession.settleSet(generation);
      }
    },
  );
}
