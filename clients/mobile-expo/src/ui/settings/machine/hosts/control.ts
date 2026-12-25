import {
  hostServiceWriteLatches,
  useHostServiceWriteLatchStore,
} from "@/components/settings/panels/host-service-write-latch-store";
import type { HostStatusUpdateOperation } from "@traycer/protocol/host/status/index";
import { hostPolicyWritable } from "../reference/host-policy-write-route";
import type { HostState } from "./state";
import {
  useHostUpdates,
  useUpdateFacts,
  type HostUpdates,
  type UpdateFacts,
} from "./updates";
import { useHostWork, type HostWork } from "./work";

type AttemptOperation = Extract<
  HostStatusUpdateOperation,
  { readonly kind: "attempt" }
>;

/** What a computer's pages may change now, and what is already changing. */
export interface HostControl {
  readonly facts: UpdateFacts;
  readonly updates: HostUpdates;
  readonly work: HostWork;
  readonly registering: boolean;
  readonly deregistering: boolean;
  /** Something is changing the computer, so no other change may start. */
  readonly pending: boolean;
  readonly mayWritePolicy: boolean;
  /** An update the computer took by itself, waiting to finish. */
  readonly park: AttemptOperation | null;
}

function automaticPark(
  host: HostState,
  facts: UpdateFacts,
): AttemptOperation | null {
  const operation = host.status.data?.updateOperation ?? null;
  const { view } = facts;
  return operation?.kind === "attempt" &&
    (operation.phase === "waiting-for-work" ||
      operation.phase === "waiting-to-activate") &&
    view?.kind === operation.phase &&
    !view.qualified &&
    operation.execution === "parked" &&
    (operation.trigger === "automatic" || operation.trigger === "support-floor")
    ? operation
    : null;
}

export function useHostControl(
  host: HostState,
  incarnation: string,
  showAll: boolean,
): HostControl {
  const { work } = useHostWork(host.hostId);
  const facts = useUpdateFacts(host);
  const latches = useHostServiceWriteLatchStore((state) =>
    hostServiceWriteLatches(state.byHost, host.hostId),
  );
  const registering = work.register || latches.registerRestartLikelyAt !== null;
  const deregistering =
    work.deregister || latches.deregisterAcceptedAt !== null;
  const locked =
    work.restart ||
    work.rename ||
    work.policy !== null ||
    facts.executing ||
    registering ||
    deregistering ||
    facts.accepted;
  const updates = useHostUpdates(host, facts, locked, incarnation, showAll);
  return {
    facts,
    updates,
    work,
    registering,
    deregistering,
    pending: locked || updates.sending !== null,
    mayWritePolicy: hostPolicyWritable(host.route) && host.canEdit,
    park: automaticPark(host, facts),
  };
}
