import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { useRef, useState, type ReactNode } from "react";
import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
import type {
  HostRestartRequestResult,
  HostServiceRestartResult,
} from "@traycer-clients/shared/platform/runner-host";
import {
  RestartHostConfirmDialog,
  type RestartHostAnswer,
} from "@/components/host/restart-host-confirm-dialog";
import {
  looksDialable,
  resolveLocalEntry,
} from "@/components/host/local-host-entry";
import {
  busyRestartMessage,
  HOST_CHANGED_DESCRIPTION,
  SERVICE_RESTART_BUSY_MESSAGE,
  SERVICE_RESTART_NO_LOCAL_HOST_MESSAGE,
  withForceOffer,
} from "@/components/host/host-restart-copy";
import { useHostRestart } from "@/components/settings/panels/host-overview-rpc";
import { newTransitionId } from "@/components/settings/panels/host-overview-transition-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useHostBinding } from "@/lib/host";
import {
  runnerMutationKeys,
  runnerQueryKeys,
} from "@/lib/query-keys/runner-mutation-keys";
import { toastHostRestartDeclined } from "@/lib/host-restart-toast";
import { toastFromRunnerError } from "@/lib/runner-error-toast";
import { useRunnerHost } from "@/providers/use-runner-host";

/**
 * What came of asking a host that did not restart, bound to that host. The
 * binding is load-bearing rather than informational: the force leg respawns
 * whatever local host exists when it runs, so an answer must never be acted on
 * once it stops describing that process.
 */
interface UnrestartedHost {
  readonly hostId: string;
  /** Only a host that said it is busy may be forced from here. */
  readonly kind: "busy" | "unanswered";
  readonly message: string;
}

/**
 * One armed restart claim. Keyed by host because a `transitionId` names a
 * claim granted by a single host process - reusing it against a different one
 * asks that host to adopt a transition it never started.
 */
interface ArmedRestartId {
  readonly hostId: string;
  readonly transitionId: string;
}

/** What a confirm click resolves to, from values re-read AT click time. */
type ConfirmAction = "host-changed" | "cooperative" | "unreachable" | "force";

/**
 * The confirm decision, as data rather than nested branches in the handler.
 *
 * Ordering is the invariant: a host that changed under the dialog is refused
 * before anything is dispatched; a client we can ask is always asked; a host
 * that looks reachable but has no client is said to be so rather than killed
 * silently; and only a host with no dialable route left falls
 * straight through to the respawn, which is how a stopped host comes back.
 */
function decideConfirmAction(
  liveHostId: string | null,
  localHostId: string | null,
  hasCooperativeClient: boolean,
  localHostLooksDialable: boolean,
): ConfirmAction {
  if (
    liveHostId !== null &&
    localHostId !== null &&
    liveHostId !== localHostId
  ) {
    return "host-changed";
  }
  if (hasCooperativeClient) return "cooperative";
  if (localHostLooksDialable) return "unreachable";
  return "force";
}

/**
 * Whether what was said of `askedHostId` stopped describing the host a respawn
 * would hit, because this machine's local host was replaced meanwhile. No
 * local host at all is "cannot tell", not a replacement: a busy host can drop
 * off the list for a moment.
 */
function isAnotherHost(
  askedHostId: string | null,
  localHostId: string | null,
): boolean {
  return (
    askedHostId !== null && localHostId !== null && askedHostId !== localHostId
  );
}

/**
 * What the confirm dispatches first. Force is never first: it is always the
 * disclosed second step.
 *
 * - `cooperative`: the claim-gated `host.restart` RPC. The host exits for a
 *   restart its SUPERVISOR performs in-process, so the supervisor survives.
 * - `service`: the idle-gated service cycle (`host restart --if-idle`), which
 *   replaces the supervisor too. The lifecycle card's choice while an old
 *   supervisor is running: that supervisor would only respawn its child, and
 *   the card would keep asking for the restart it just did.
 */
export type LocalHostRestartFirstLeg = "cooperative" | "service";

interface LocalHostRestartFlowProps {
  /** The surface's "Restart Host was invoked" state; the flow owns the rest. */
  readonly requested: boolean;
  readonly firstLeg: LocalHostRestartFirstLeg;
  /** Clears that state. Every path out of the flow funnels through this. */
  readonly onClose: () => void;
}

/**
 * The cooperative RPC failed rather than answering busy. For the menu/tray
 * surfaces this is most often the exact host state the restart action exists
 * to fix - a hung process whose handshake completed long ago - so the window
 * leaves a way on from it. Force restart is not that way: the host never said
 * it is busy.
 */
const UNANSWERED_RESTART_MESSAGE =
  "This host didn't complete the restart request. It may be stuck, still " +
  "starting up, or too old to stop cleanly on its own. Restarting without " +
  "asking ends whatever it is running.";

/**
 * The host is dialable but no client could be built for it - the renderer has
 * no authenticated request context (signed out, or a credential lease being
 * renewed). The process is alive and may be busy, so this is NOT the
 * no-local-host case: the user gets the destructive choice explicitly instead
 * of the flow taking it on their behalf.
 */
const UNREACHABLE_CLIENT_MESSAGE =
  "Traycer couldn't open a connection to ask this host to restart. You may " +
  "be signed out, or its credentials may be refreshing. Restarting without " +
  "asking ends whatever it is running.";

/**
 * The answer as the window draws it, with what each of its buttons does.
 *
 * Force is offered only over the host that said it is busy. With no local host
 * known, whichever one runs by then may be another. A respawn on its way takes
 * the host off the list itself, so its button stays until it is answered.
 */
function shownAnswer(input: {
  readonly answer: UnrestartedHost | null;
  readonly localHostId: string | null;
  readonly isForcing: boolean;
  readonly onForce: (hostId: string) => void;
  readonly onDontAsk: (hostId: string) => void;
}): RestartHostAnswer | null {
  const { answer, localHostId, isForcing } = input;
  if (answer === null) return null;
  const { hostId, message } = answer;
  if (answer.kind === "unanswered")
    return {
      kind: "unanswered",
      message,
      onDontAsk: () => input.onDontAsk(hostId),
    };
  const forceOffered = isForcing || localHostId === hostId;
  return {
    kind: "busy",
    message: forceOffered ? withForceOffer(message) : message,
    force: forceOffered
      ? { isForcing, onForce: () => input.onForce(hostId) }
      : null,
  };
}

/**
 * The forced bridge respawn, shared by both arms of the flow.
 *
 * Given the host that said it is busy, it goes as the fenced repair: that waits
 * its turn on the desktop as the plain respawn does, and the desktop checks
 * that this machine's host is still that one when its turn comes. `null` is a
 * respawn of whichever host is local, which is how a stopped or hung one comes
 * back.
 *
 * Under the SAME mutation key as the Settings force offer, so every
 * cache-derived restart gate (`useIsMutatingOf` on this key) sees a menu/tray
 * initiated respawn too - the menu's old mutation ran under its own key and
 * was invisible to the Settings page-wide lifecycle gate.
 *
 * `onRestarted` fires only for a respawn the bridge actually performed. That
 * ENDS the logical restart action, which the caller's armed `transitionId`
 * outlives if nothing says so: the id is deliberately kept across an ambiguous
 * cooperative failure (see `dispatchCooperative`), and forcing after such a
 * failure is a definitive end - the process it named is gone. A `declined`
 * result performed nothing, so it deliberately does NOT fire and the id stays
 * armed for a retry that may still need to adopt the claim.
 */
function useForceHostRespawn(
  close: () => void,
  onRestarted: () => void,
): {
  readonly forceRestart: UseMutationResult<
    HostRestartRequestResult,
    Error,
    { readonly busyHostId: string | null }
  >;
  readonly announceRestartRequested: () => void;
} {
  const runnerHost = useRunnerHost();
  const queryClient = useQueryClient();
  const announceRestartRequested = (): void => {
    toast.success("Host restart requested");
    const traycerCli = runnerHost.traycerCli;
    if (traycerCli !== null) {
      void queryClient.invalidateQueries({
        queryKey: runnerQueryKeys.traycerHostStatus(traycerCli),
      });
    }
    const management = runnerHost.hostManagement;
    if (management === null) return;
    // A respawn is an activation cycle: a staged version can come up live, so
    // the update-state reads must be refreshed alongside the installed record.
    void queryClient.invalidateQueries({
      queryKey: runnerQueryKeys.hostInstalledRecord(management),
    });
    void queryClient.invalidateQueries({
      queryKey: runnerQueryKeys.hostAvailableVersionsScope(management),
    });
    void queryClient.invalidateQueries({
      queryKey: runnerQueryKeys.hostRegistryUpdate(management),
    });
  };
  const forceRestart = useMutation<
    HostRestartRequestResult,
    Error,
    { readonly busyHostId: string | null }
  >({
    mutationKey: runnerMutationKeys.hostRestart(),
    mutationFn: async ({ busyHostId }) => {
      const management = runnerHost.hostManagement;
      if (busyHostId === null || management === null)
        return runnerHost.requestHostRespawn();
      const result = await management.runDoctorRepairQueued({
        repair: "restart",
        expectedHostId: busyHostId,
      });
      return result.kind === "declined" ? result : { kind: "restarted" };
    },
    onSuccess: (result) => {
      close();
      // `declined` resolves (rather than rejecting) because it is not an
      // error - even a forced respawn is deliberately not performed when the
      // host was removed by the user or another process holds the management
      // lock; see `toastHostRestartDeclined`.
      if (result.kind === "declined") {
        toastHostRestartDeclined(result.message);
        return;
      }
      onRestarted();
      announceRestartRequested();
    },
    onError: (err) => {
      close();
      toastFromRunnerError(err, "Couldn't restart host");
    },
  });
  return { forceRestart, announceRestartRequested };
}

/**
 * The idle-gated service restart, fenced to the host id it is given. Under
 * the SAME mutation key as the forced respawn, so every cache-derived restart
 * gate sees it: it is a restart of this machine's host too.
 */
function useServiceHostRestart(): UseMutationResult<
  HostServiceRestartResult,
  Error,
  { readonly hostId: string }
> {
  const runnerHost = useRunnerHost();
  return useMutation<
    HostServiceRestartResult,
    Error,
    { readonly hostId: string }
  >({
    mutationKey: runnerMutationKeys.hostRestart(),
    mutationFn: ({ hostId }) => {
      const management = runnerHost.hostManagement;
      if (management === null) {
        return Promise.reject(new Error("No local host bridge is available."));
      }
      return management.restartHostServiceIfHostIdle({
        expectedHostId: hostId,
      });
    },
  });
}

/**
 * The menu/tray "Restart Host" flow: cooperative first, force only by explicit
 * choice.
 *
 * Both native surfaces used to confirm and then jump straight to the bridge
 * respawn - `host restart --force` - which silently destroyed the in-progress
 * work the CLI's cooperative claim exists to protect (the GUI was strictly
 * more destructive than the CLI). This flow gives them the shape Settings →
 * Overview already has: attempt the claim-gated `host.restart` RPC, and when
 * the host refuses because work is in flight, put the live session count in
 * front of the user with Force restart as the explicit, destructive choice.
 *
 * Target resolution is the LOCAL machine's host by construction, never the
 * app-wide active host (which can be a remote machine): the force leg is a
 * bridge respawn of THIS machine's host process, so the cooperative leg must
 * ask the same process the force leg would kill.
 *
 * Split on the host-runtime binding because `useHostClientForHostId` - the one
 * shared "which host does this id resolve to" resolution - THROWS without a
 * mounted runtime, and a surface whose whole job is a safe restart must not be
 * the thing that crashes the root. The app renders its router beneath
 * `HostRuntimeProvider`, which shows a fallback rather than children until the
 * binding publishes, so the bound arm is the one production takes.
 */
export function LocalHostRestartFlow(
  props: LocalHostRestartFlowProps,
): ReactNode {
  const binding = useHostBinding();
  if (binding === null) {
    // The service leg is fenced to this machine's host id, and without a
    // binding there is none to read - and a force straight from the confirm
    // is exactly what that leg exists not to do.
    return props.firstLeg === "service" ? (
      <UnboundServiceRestartFlow {...props} />
    ) : (
      <ForceOnlyRestartFlow {...props} />
    );
  }
  return <CooperativeFirstRestartFlow {...props} />;
}

/** The service leg with no host id to fence it to: confirm, then refuse. */
function UnboundServiceRestartFlow(
  props: LocalHostRestartFlowProps,
): ReactNode {
  return (
    <RestartHostConfirmDialog
      hostId={null}
      answer={null}
      open={props.requested}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      isPending={false}
      onConfirm={() => {
        props.onClose();
        toastHostRestartDeclined(SERVICE_RESTART_NO_LOCAL_HOST_MESSAGE);
      }}
    />
  );
}

/**
 * Confirm → forced bridge respawn, exactly what both surfaces shipped before
 * this flow existed. Reached only when NO host runtime is mounted, so there is
 * no transport to ask a cooperative question over and no id to ask about.
 *
 * Not a claim that such a host has nothing to protect - it may be alive and
 * busy; we simply cannot ask it. In this tree the app mounts both listeners
 * under `HostRuntimeProvider`, which renders its fallback rather than children
 * until the binding publishes, so production does not reach this arm today.
 * It exists because `useHostClientForHostId` THROWS without that provider, and
 * a surface that force-restarts must not be the thing that crashes the root.
 */
function ForceOnlyRestartFlow(props: LocalHostRestartFlowProps): ReactNode {
  // No armed transition id on this arm - it never mints one, because it never
  // reaches the cooperative RPC that a transition id identifies.
  const { forceRestart } = useForceHostRespawn(props.onClose, () => undefined);
  return (
    <RestartHostConfirmDialog
      hostId={null}
      answer={null}
      open={props.requested}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      isPending={forceRestart.isPending}
      onConfirm={() => forceRestart.mutate({ busyHostId: null })}
    />
  );
}

/**
 * Fallback semantics (deliberate): confirm dispatches the bridge respawn
 * directly only where there is no cooperative route to attempt at all - no
 * local host id resolves, so there is no client to dial. A host that merely
 * looks unsupported is still asked; what a cached manifest claims about it is
 * never allowed to authorize the kill (see `cooperativeClient` below).
 *
 * No renderer-side gate against in-flight update/activate mutations, on
 * purpose: the host's claim machinery already refuses a restart whose
 * `transitionId` would cut into someone else's in-flight transition (that
 * refusal is the busy verdict this flow renders), and the desktop main
 * process serializes every bridge mutation - respawn included - in one lane.
 * A renderer gate would re-state guarantees those layers own.
 */
function CooperativeFirstRestartFlow(
  props: LocalHostRestartFlowProps,
): ReactNode {
  const binding = useHostBinding();
  const directoryQuery = useHostDirectoryList();
  // `null` from BOTH sources (see `resolveLocalHostId`) is SETTLED, not "still
  // loading" - which is what makes falling back to force legitimate. The
  // ordering that guarantees it: `IRunnerHost.onLocalHostChange` fires
  // synchronously on subscribe with the current snapshot (or `null`),
  // `HostDirectoryService` assigns `localEntry` in that callback while
  // installing the subscription inside `startSeeded()`, and the runtime
  // provider awaits `directory.startSeeded()` before publishing the binding
  // this component renders under. So a real snapshot is in hand by the first
  // render. If that contract ever turns async, this read silently becomes
  // "unknown" and the force path turns back into the silent kill this flow
  // exists to remove - gate it then.
  //
  // Boot stopped awaiting the REGISTRY LISTING (`start()` -> `startSeeded()`),
  // which does not touch the contract above: the local half is still awaited,
  // and it is the only half either source here reads. `resolveLocalEntry`'s
  // fallback scans `directoryQuery.data` for `kind === "local"`, and the
  // merged snapshot's only local row IS `getLocalEntry()`'s - so the fallback
  // is strictly weaker than the live read it backs up, and a listing that has
  // not landed cannot change what it finds. Remote rows have never been able
  // to make this answer `null` or non-`null`.
  const localEntry = resolveLocalEntry(
    binding === null ? null : binding.directory.getLocalEntry(),
    directoryQuery.data,
  );
  const localHostId = localEntry === null ? null : localEntry.hostId;
  const client = useHostClientForHostId(localHostId);
  // NO capability gate on this dispatch, deliberately - not even the tri-state
  // one. The negotiated-manifest registry answers from a host's LAST handshake
  // and is refreshed by traffic alone: it never evicts, so a `false` recorded
  // against an old host survives that host being upgraded in place until some
  // unrelated RPC happens to refresh it, and `null` only ever meant "nobody has
  // asked yet". Neither is current evidence about the process we are about to
  // kill, and the registry's own docs warn against parking a decision on a
  // recorded absence.
  //
  // The cooperative RPC is its own probe: dialing performs the handshake, so
  // attempting it is both the question and the answer. A host that has
  // `host.restart` runs it; one that genuinely lacks it rejects into the force
  // offer below. That costs a too-old host one round trip and one extra click,
  // and buys the guarantee that nothing is ever killed on a cached verdict.
  //
  // `useHostClientForHostId(null)` follows the app-wide default host, which
  // is exactly the client this flow must never dispatch against - hence the
  // id-null guard rides with the client, not just with the dispatch.
  const cooperativeClient = localHostId !== null ? client : null;
  const restart = useHostRestart(cooperativeClient);

  // Non-null once the cooperative attempt settled anything other than
  // "accepted". It carries the host id it describes, because
  // `requestHostRespawn()` is NOT host-scoped - it respawns whichever local
  // host this machine has at the moment it is called - so an offer that
  // outlives a local host identity change would put A's session count above a
  // button that kills B, whose claim was never asked and whose sessions were
  // never counted.
  const [answer, setAnswer] = useState<UnrestartedHost | null>(null);
  // The host the person chose to restart without asking it first. The question
  // is shown again for that, and its confirm goes to the respawn.
  const [unaskedHostId, setUnaskedHostId] = useState<string | null>(null);
  // A dismissed-mid-flight cooperative attempt settles AFTER close and parks
  // its verdict here, where the NEXT invocation would render it as a stale
  // answer that skipped confirm. Reset on the closed→requested
  // transition so every invocation starts at the confirm step;
  // adjust-during-render (the same pattern the Settings restart confirm uses
  // for its stale-open window) so the reset lands in the opening commit.
  const [prevRequested, setPrevRequested] = useState(props.requested);
  if (prevRequested !== props.requested) {
    setPrevRequested(props.requested);
    if (props.requested) {
      setAnswer(null);
      setUnaskedHostId(null);
    }
  }
  // Same discipline for the other way this offer goes stale: the host it
  // describes was replaced while it sat open. Drop it and fall back to the
  // confirm step, which re-asks the NEW host cooperatively instead of
  // presenting the old one's verdict over a kill.
  if (isAnotherHost(answer?.hostId ?? null, localHostId)) setAnswer(null);
  if (isAnotherHost(unaskedHostId, localHostId)) setUnaskedHostId(null);
  // The claim-adoption contract `host.restart` documents: minted when the
  // action is armed, REUSED for a retry after an ambiguous transport failure
  // (the host may already hold the claim under it), cleared on every
  // definitive answer so a genuinely new action never adopts a stale claim.
  //
  // Keyed by host id, because a claim is granted by ONE host: adopting an id
  // minted against A when dispatching to B is precisely the cross-transition
  // correlation the contract forbids. (Kept as a ref rather than reset during
  // render because writing `ref.current` while rendering is an error under the
  // React Compiler rules; the dispatch below re-mints on a host mismatch.)
  const armedRestartIdRef = useRef<ArmedRestartId | null>(null);

  const close = (): void => {
    setAnswer(null);
    setUnaskedHostId(null);
    props.onClose();
  };
  // Both click handlers re-read the LIVE local host rather than trusting the
  // rendered value: a host identity change arrives as a store update, so a
  // click processed against the previous committed render would compare stale
  // against stale and sail through. `getLocalEntry()` is synchronous and
  // current at the instant of the click.
  const liveHostIdNow = (): string | null => {
    if (binding === null) return null;
    const entry = binding.directory.getLocalEntry();
    return entry === null ? null : entry.hostId;
  };
  const refuseForHostChange = (): void => {
    close();
    toast.info("Host changed", { description: HOST_CHANGED_DESCRIPTION });
  };
  const { forceRestart, announceRestartRequested } = useForceHostRespawn(
    close,
    () => {
      armedRestartIdRef.current = null;
    },
  );
  // Cache-derived rather than observer-derived: menu, tray and Settings all
  // submit respawns under this key, and each surface's own observer only sees
  // its own dispatches.
  const respawnInFlight =
    useIsMutatingOf({ mutationKey: runnerMutationKeys.hostRestart() }) > 0;
  const serviceRestart = useServiceHostRestart();

  // The service leg, against THIS machine's host id and no other: main
  // refuses it if that is no longer the local host, and a busy host keeps
  // running and comes back as the same busy answer the cooperative leg's
  // busy verdict opens.
  const dispatchService = (hostId: string): void => {
    serviceRestart.mutate(
      { hostId },
      {
        onSuccess: (result) => {
          switch (result.kind) {
            case "host-busy":
              setAnswer({
                hostId,
                kind: "busy",
                message: SERVICE_RESTART_BUSY_MESSAGE,
              });
              return;
            case "declined":
              close();
              toastHostRestartDeclined(result.message);
              return;
            case "restarted":
              close();
              announceRestartRequested();
              return;
          }
        },
        onError: (err) => {
          close();
          toastFromRunnerError(err, "Couldn't restart host");
        },
      },
    );
  };

  const dispatchCooperative = (hostId: string): void => {
    // Adopt the armed id only when it was minted against THIS host; a
    // different host means a different claim-granting process, so that id is
    // spent as far as this dispatch is concerned.
    const armed = armedRestartIdRef.current;
    const transitionId =
      armed !== null && armed.hostId === hostId
        ? armed.transitionId
        : newTransitionId();
    armedRestartIdRef.current = { hostId, transitionId };
    restart.mutate(
      { transitionId },
      {
        onSuccess: (response) => {
          // A definitive answer ends this action: accepted means the claim is
          // spent, busy means it was refused outright. Either way the next
          // confirm is a NEW action and must not adopt this id.
          armedRestartIdRef.current = null;
          if (response.outcome === "busy") {
            setAnswer({
              hostId,
              kind: "busy",
              message: busyRestartMessage(response.verdict, false),
            });
            return;
          }
          close();
          announceRestartRequested();
        },
        onError: () => {
          // Deliberately NOT cleared: a transport failure says nothing about
          // whether the host granted the claim, so the id stays armed for the
          // retry that adopts it.
          setAnswer({
            hostId,
            kind: "unanswered",
            message: UNANSWERED_RESTART_MESSAGE,
          });
        },
      },
    );
  };

  const askPending = restart.isPending || serviceRestart.isPending;
  const respawn = (askedHostId: string, isBusy: boolean): void => {
    const liveHostId = liveHostIdNow();
    if (liveHostId === null) {
      close();
      toastHostRestartDeclined(SERVICE_RESTART_NO_LOCAL_HOST_MESSAGE);
      return;
    }
    if (liveHostId !== askedHostId) {
      refuseForHostChange();
      return;
    }
    forceRestart.mutate({ busyHostId: isBusy ? askedHostId : null });
  };
  return (
    <RestartHostConfirmDialog
      hostId={localHostId}
      open={props.requested}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      answer={shownAnswer({
        answer,
        localHostId,
        // The service ask runs under the respawn's mutation key too.
        isForcing: (forceRestart.isPending || respawnInFlight) && !askPending,
        onForce: (busyHostId) => respawn(busyHostId, true),
        onDontAsk: (askedHostId) => {
          setAnswer(null);
          setUnaskedHostId(askedHostId);
        },
      })}
      isPending={askPending || (answer === null && forceRestart.isPending)}
      onConfirm={() => {
        if (unaskedHostId !== null) {
          respawn(unaskedHostId, false);
          return;
        }
        const action = decideConfirmAction(
          liveHostIdNow(),
          localHostId,
          cooperativeClient !== null,
          looksDialable(localEntry),
        );
        if (action === "host-changed") {
          refuseForHostChange();
          return;
        }
        if (props.firstLeg === "service") {
          // Never the force fallback below: with no id to fence to, the
          // service leg refuses rather than kill an unasked host.
          if (localHostId === null) {
            close();
            toastHostRestartDeclined(SERVICE_RESTART_NO_LOCAL_HOST_MESSAGE);
            return;
          }
          dispatchService(localHostId);
          return;
        }
        if (action === "cooperative" && localHostId !== null) {
          dispatchCooperative(localHostId);
          return;
        }
        // Asking again never falls through to the respawn: only the buttons
        // that say so may end work.
        const askedHostId = localHostId ?? answer?.hostId ?? null;
        if (
          (action === "unreachable" || answer !== null) &&
          askedHostId !== null
        ) {
          setAnswer({
            hostId: askedHostId,
            kind: "unanswered",
            message: UNREACHABLE_CLIENT_MESSAGE,
          });
          return;
        }
        forceRestart.mutate({ busyHostId: null });
      }}
    />
  );
}
