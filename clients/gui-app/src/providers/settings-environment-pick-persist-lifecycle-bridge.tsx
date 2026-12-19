import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { moveDirectionSchema } from "@traycer/protocol/environment/move-plan";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useAuthIdentityTransition,
  type AuthIdentityTransition,
} from "@/hooks/auth/use-auth-identity-transition";
import { settingsEnvironmentPickKey } from "@/lib/persist";
import {
  browserTabId,
  subscribeBrowserTabId,
} from "@/lib/browser-tab-identity";
import { useDesktopWindowId } from "@/lib/windows/desktop-window-id";
import {
  environmentPickValue,
  PERSONAL_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import {
  computerPick,
  type SavedMove,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

/** The computer the window showed inside a configuration (`environmentPickValue`). */
interface SavedHost {
  readonly environment: string;
  readonly hostId: string;
  readonly name: string;
}

/** What one window saves for one account. */
interface SavedRecord {
  readonly pick: EnvironmentPick | null;
  readonly host: SavedHost | null;
  readonly waitingForMove?: SavedMove;
  readonly localReconciliations?: readonly SavedMove[];
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function field(value: object, key: string): unknown {
  return Reflect.get(value, key);
}

function savedPick(pick: unknown): EnvironmentPick | null {
  if (typeof pick !== "object" || pick === null) return null;
  const kind = field(pick, "kind");
  if (kind === "personal") return PERSONAL_PICK;
  if (kind === "team") {
    const environmentId = text(field(pick, "environmentId"));
    return environmentId === null ? null : { kind: "team", environmentId };
  }
  if (kind !== "local") return null;
  const hostId = text(field(pick, "hostId"));
  const hostName = field(pick, "hostName");
  return hostId === null || typeof hostName !== "string"
    ? null
    : { kind: "local", hostId, hostName };
}

function savedHost(host: unknown): SavedHost | null {
  if (typeof host !== "object" || host === null) return null;
  const environment = text(field(host, "environment"));
  const hostId = text(field(host, "hostId"));
  const name = field(host, "name");
  return environment === null || hostId === null || typeof name !== "string"
    ? null
    : { environment, hostId, name };
}

function isDestinationKind(
  value: unknown,
): value is "local" | "team" | "personal" {
  return value === "local" || value === "team" || value === "personal";
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function savedMove(value: unknown): SavedMove | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const hostId = text(field(value, "hostId"));
  const hostName = field(value, "hostName");
  const acceptanceId = text(field(value, "acceptanceId"));
  const direction = moveDirectionSchema.safeParse(field(value, "direction"));
  const commitGeneration = field(value, "commitGeneration");
  const destinationKind = field(value, "destinationKind");
  const sourceEnvironmentId = text(field(value, "sourceEnvironmentId"));
  const targetEnvironmentId = text(field(value, "targetEnvironmentId"));
  if (
    hostId === null ||
    typeof hostName !== "string" ||
    acceptanceId === null ||
    !direction.success ||
    !isPositiveSafeInteger(commitGeneration) ||
    !isDestinationKind(destinationKind) ||
    direction.data.startsWith("local_to_") !== (sourceEnvironmentId === null) ||
    !direction.data.endsWith("_to_" + destinationKind) ||
    (destinationKind === "team" && targetEnvironmentId === null)
  )
    return undefined;
  return {
    hostId,
    hostName,
    acceptanceId,
    sourceEnvironmentId,
    direction: direction.data,
    commitGeneration,
    destinationKind,
    targetEnvironmentId,
  };
}

function readRecord(name: string): SavedRecord | null {
  try {
    const raw = window.localStorage.getItem(name);
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const state = field(parsed, "state");
    if (typeof state !== "object" || state === null) return null;
    const local = field(state, "localReconciliations");
    return {
      localReconciliations: Array.isArray(local)
        ? local
            .map(savedMove)
            .filter(
              (move): move is SavedMove => move?.destinationKind === "local",
            )
        : [],
      pick: savedPick(field(state, "pick")),
      host: savedHost(field(state, "host")),
      waitingForMove: savedMove(field(state, "waitingForMove")),
    };
  } catch {
    return null;
  }
}

function writeRecord(name: string, record: SavedRecord): void {
  try {
    window.localStorage.setItem(
      name,
      JSON.stringify({ state: record, version: 1 }),
    );
  } catch {
    // Storage refused: the window keeps its pick until it closes.
  }
}

function removeRecord(name: string): void {
  try {
    window.localStorage.removeItem(name);
  } catch {
    // Storage refused: nothing was saved to forget.
  }
}

/** The computer the window shows inside its configuration now, if one is chosen. */
function shownHost(): SavedHost | null {
  const { pick, defaultPick } = useSettingsEnvironmentPickStore.getState();
  const environment = environmentPickValue(pick ?? defaultPick);
  if (environment === "") return null;
  const host =
    useSettingsHostScopeStore.getState().hostByEnvironment[environment];
  return host === undefined
    ? null
    : { environment, hostId: host.hostId, name: host.name };
}

/**
 * Saves, per window and per account, the configuration Settings ▸
 * Environment shows and the computer chosen inside it, and restores both
 * after a reload as they were chosen live: the pick as the window's newest
 * act, so no write that waited from before it lands over it, and the
 * computer chosen at once, so the page opens on it rather than on another.
 * A computer the account no longer has is then dropped as a live choice is
 * (`EnvironmentPickUpkeep`). A switch of account clears both in the same
 * update that changes the account, before anything renders under the new
 * one, then reads that account's record, or none; sign-out forgets it. So a
 * pick is never shown, saved or applied under another account. A browser tab
 * that takes a new id saves under it from that moment.
 */
export function SettingsEnvironmentPickPersistLifecycleBridge(): ReactNode {
  const status = useAuthStore((state) => state.status);
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const desktopWindowId = useDesktopWindowId();
  const readWindowId = useCallback(
    () => desktopWindowId ?? browserTabId(),
    [desktopWindowId],
  );
  const windowId = useSyncExternalStore(subscribeBrowserTabId, readWindowId);
  const account = useRef<{ readonly userId: string | null } | null>(null);

  const save = useCallback(() => {
    const signedIn = account.current;
    if (signedIn === null) return;
    // The account the record belongs to until the transition below has run.
    const auth = useAuthStore.getState();
    if (
      auth.status === "signed-out" ||
      (auth.contextMetadata?.userId ?? null) !== signedIn.userId
    ) {
      return;
    }
    const { pick, acts, pendingMoves } =
      useSettingsEnvironmentPickStore.getState();
    const waiting = pendingMoves.find(
      (pending) => pending.act === acts && pending.userId === signedIn.userId,
    );
    // A newer choice cancels navigation, not a confirmed return to Local.
    const local = pendingMoves
      .filter(
        (pending) =>
          pending.userId === signedIn.userId &&
          pending.act !== acts &&
          pending.move.destinationKind === "local",
      )
      .map(({ move }) => move);
    writeRecord(settingsEnvironmentPickKey(signedIn.userId, readWindowId()), {
      ...(local.length === 0 ? {} : { localReconciliations: local }),
      pick,
      host: shownHost(),
      waitingForMove: waiting?.move,
    });
  }, [readWindowId]);

  // In the auth store's own update, so no render sees one account's pick
  // under the next. Only a named retirement or another account clears: a
  // failed sign-in attempt, and a sign-out shown before its account is named,
  // hold the account (`useAuthIdentityTransition`), and their re-admission
  // restores nothing.
  useLayoutEffect(
    () =>
      useAuthStore.subscribe((next, previous) => {
        const nextUserId = next.contextMetadata?.userId ?? null;
        const held = account.current;
        // Also a retirement named over a held failure or a shown sign-out,
        // whose status was already `signed-out`.
        const retired =
          next.status === "signed-out" &&
          next.namedRetirementAccountId !== null &&
          next.namedRetirementAccountId !== previous.namedRetirementAccountId;
        const anotherAccount =
          held !== null && nextUserId !== null && nextUserId !== held.userId;
        if (!retired && !anotherAccount) return;
        if (anotherAccount) {
          const name = settingsEnvironmentPickKey(held.userId, readWindowId());
          const previousRecord = readRecord(name);
          if (
            previousRecord !== null &&
            (previousRecord.waitingForMove !== undefined ||
              previousRecord.localReconciliations?.length)
          )
            writeRecord(name, {
              pick: previousRecord.pick,
              host: previousRecord.host,
            });
        }
        useSettingsEnvironmentPickStore.setState({
          pick: null,
          pendingMoves: [],
        });
        useSettingsHostScopeStore.getState().reset();
      }),
    [readWindowId],
  );

  const onTransition = useCallback(
    (transition: AuthIdentityTransition) => {
      if (transition.kind === "signedOut") {
        const signedIn = account.current;
        if (signedIn !== null) {
          removeRecord(
            settingsEnvironmentPickKey(signedIn.userId, readWindowId()),
          );
        }
        account.current = null;
        useSettingsEnvironmentPickStore.setState((state) => ({
          pick: null,
          pendingMoves: [],
          acts: state.acts + 1,
        }));
        return;
      }
      const record = readRecord(
        settingsEnvironmentPickKey(transition.userId, readWindowId()),
      );
      // Only a reload of this account's window can resume the follow.
      // Rebase on a fresh act. A later choice, even the same row, wins.
      const move =
        transition.kind === "signedIn" ? record?.waitingForMove : undefined;
      const owner = transition.userId;
      const acts = useSettingsEnvironmentPickStore.getState().startFollow();
      const pendingMoves =
        owner === null || transition.kind !== "signedIn"
          ? []
          : [
              ...(move === undefined
                ? []
                : [{ move, act: acts, userId: owner }]),
              ...(record?.localReconciliations ?? []).map((local) => ({
                move: local,
                act: -1,
                userId: owner,
              })),
            ];
      useSettingsEnvironmentPickStore.setState({
        pick: computerPick(record?.pick ?? null),
        acts,
        pendingMoves,
        moveActs: new Map(
          pendingMoves.map((pending) => [pending.move.hostId, pending.act]),
        ),
      });
      const host = record?.host ?? null;
      if (host !== null) {
        useSettingsHostScopeStore.setState((state) => ({
          hostByEnvironment: {
            ...state.hostByEnvironment,
            [host.environment]: { hostId: host.hostId, name: host.name },
          },
        }));
      }
      // Saves from here on: the record is read before anything overwrites it.
      account.current = { userId: transition.userId };
    },
    [readWindowId],
  );

  useAuthIdentityTransition(status, userId, onTransition);

  // A tab that took a new id carries its record to it.
  useEffect(save, [windowId, save]);

  useEffect(() => {
    const unsubscribePick = useSettingsEnvironmentPickStore.subscribe(save);
    const unsubscribeHost = useSettingsHostScopeStore.subscribe(save);
    return () => {
      unsubscribePick();
      unsubscribeHost();
    };
  }, [save]);

  return null;
}
