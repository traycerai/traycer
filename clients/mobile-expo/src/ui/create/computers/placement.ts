import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  hostOptionTeamOwner,
  isHostOptionSelectable,
  isSleepingSandboxPick,
} from "@/components/settings/host-scope/host-option-model";
import { browserTabId } from "@/lib/browser-tab-identity";
import { newBotHost, type NewBotHostAnswer } from "@/lib/composer/new-bot-host";
import { installNewTaskHostReader } from "@/lib/composer/new-task-host-reader";
import {
  composerSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import type { ComputerClient } from "../../../client";
import {
  hostDirectory,
  type HostsSnapshot,
} from "../../../live/directory/hosts";
import type { Remote } from "../creation";

const NO_IDS: ReadonlySet<string> = new Set();

/** The one order for the computer a new task starts on, while none is picked. */
function newTaskHost(directory: HostsSnapshot): NewBotHostAnswer {
  return newBotHost({
    hosts: directory.hosts,
    viewerId: directory.viewerId,
    ownersRead: directory.status !== "loading",
    servingHostId: directory.servingHostId,
    leases: [],
    returnWatchHostIds: [],
    localHostId: null,
    thisComputerStarting: false,
    lastUsedHostId: null,
    chatsRead: true,
    taskHostIds: NO_IDS,
    team: null,
    sandboxList: directory.sandboxes,
    unfinishedSandboxHostIds: NO_IDS,
    olderHostIds: NO_IDS,
    stagedAhead: false,
  });
}

/** Tells the reference's draft store which computer's folders a new draft takes. */
export function placeNewDraftsBy(computer: ComputerClient) {
  installNewTaskHostReader(() => {
    if (computer.accountReads === undefined || computer.remote === null)
      return { hostId: computer.remote?.hostId ?? null, tier: "effective" };
    const { hostId, tier } = newTaskHost(hostDirectory(computer).getSnapshot());
    return { hostId, tier };
  });
}

const NO_HOSTS: HostsSnapshot = {
  hosts: [],
  status: "ready",
  sandboxes: "read",
  servingHostId: null,
  viewerId: null,
};
const never = () => () => undefined;

/** Every computer the person can see, kept current while a screen shows it. */
export function useHosts(computer: ComputerClient): HostsSnapshot {
  const directory =
    computer.accountReads === undefined || computer.remote === null
      ? null
      : hostDirectory(computer);
  return useSyncExternalStore(
    directory?.subscribe ?? never,
    directory?.getSnapshot ?? (() => NO_HOSTS),
  );
}

export interface Placement {
  readonly hostId: string | null;
  readonly name: string;
  /** The computer itself, once there is a connection to it. */
  readonly client: ComputerClient | null;
  readonly remote: Remote | null;
  readonly host: HostScopeOption | null;
  readonly picked: boolean;
  /** The computer the person picked, whether or not it can serve. */
  readonly pin: string | null;
  /** It is a sandbox at rest, which only a start can bring up. */
  readonly sleeping: boolean;
  readonly teamId: string | null;
  /** Why nothing can start there now. A sandbox at rest is not a reason. */
  readonly refusal: string | null;
  pick(hostId: string): void;
  retry(): void;
}

type Dial =
  | { readonly hostId: string; readonly client: ComputerClient }
  | { readonly hostId: string; readonly error: string };

/** Where a start-page draft runs: the person's pick, or what the order says. */
export function usePlacement(computer: ComputerClient): Placement {
  const directory = useHosts(computer);
  const key = composerSurfaceKey(browserTabId());
  const pin = useSurfaceHostSelectionStore(
    (state) => state.selections[key] ?? null,
  );
  const setSelection = useSurfaceHostSelectionStore(
    (state) => state.setSelection,
  );
  const answer = useMemo(() => newTaskHost(directory), [directory]);
  const hostId = pin ?? answer.hostId ?? directory.servingHostId;
  const host =
    directory.hosts.find((option) => option.hostId === hostId) ?? null;
  const serving = hostId === null || hostId === computer.remote?.hostId;
  const sleeping = host !== null && isSleepingSandboxPick(host);
  const reachable =
    host !== null &&
    !sleeping &&
    isHostOptionSelectable(host, "pin", { kind: "available" });

  const [dial, setDial] = useState<Dial | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (serving || !reachable) return;
    let current = true;
    void hostDirectory(computer)
      .clientFor(hostId)
      .then(
        (client) => {
          if (current) setDial({ hostId, client });
        },
        (error: unknown) => {
          if (current)
            setDial({
              hostId,
              error: error instanceof Error ? error.message : String(error),
            });
        },
      );
    return () => {
      current = false;
    };
  }, [computer, hostId, serving, reachable, attempt]);
  const dialled = dial?.hostId === hostId ? dial : null;
  const client = serving
    ? computer
    : dialled !== null && "client" in dialled
      ? dialled.client
      : null;

  const name = host?.name ?? (serving ? computer.name : "The selected device");
  const refusal =
    serving || sleeping || client !== null
      ? null
      : host === null || !reachable
        ? directory.status === "loading"
          ? "Finding your hosts…"
          : `${name} is offline. Start this from another device, or try again once it's back.`
        : dialled !== null && "error" in dialled
          ? dialled.error
          : `${name} isn't connected yet. Wait for it to come up and send again.`;
  const pick = useCallback(
    (next: string) => setSelection(key, next),
    [setSelection, key],
  );
  const retry = useCallback(() => {
    setDial(null);
    setAttempt((count) => count + 1);
  }, []);
  return {
    hostId,
    name,
    client,
    remote: client?.remote ?? null,
    host,
    picked: pin !== null,
    pin,
    sleeping,
    teamId: host === null ? null : (hostOptionTeamOwner(host)?.teamId ?? null),
    refusal,
    pick,
    retry,
  };
}
