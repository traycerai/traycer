import { useEffect, useRef } from "react";
import {
  hostServiceWriteLatches,
  useHostServiceWriteLatchStore,
} from "@/components/settings/panels/host-service-write-latch-store";
import {
  describeOverviewDegrade,
  overviewMethodDegrade,
} from "@/components/settings/panels/host-overview-model";
import { mayHaveReachedHost } from "@traycer/protocol/host-transport/remote/rpc-types";
import { toast } from "../../../shell/toast";
import { confirmDestructive, Group, Note, Row, rpc } from "../../controls";
import { useCell } from "../cell";
import {
  DEREGISTER_ACCEPTED_LATCH_MS,
  describeDeregisterConfirm,
  describeRegisterConfirm,
  describeServiceDeregisterFailure,
  describeServiceRegisterFailure,
  describeServiceState,
  REGISTER_RESTART_LATCH_MS,
} from "../reference/host-service";
import type { HostControl } from "./control";
import { sayFailed } from "./failed";
import type { HostState } from "./state";
import { useHostWork } from "./work";

const latchStore = () => useHostServiceWriteLatchStore.getState();

/** Holds the service's buttons while the computer restarts or shuts down. */
export function useServiceLatches(host: HostState) {
  const { hostId } = host;
  const usable = host.phase === "usable";
  const reread = host.live?.service.reread;
  const { registerRestartLikelyAt, deregisterAcceptedAt } =
    useHostServiceWriteLatchStore((state) =>
      hostServiceWriteLatches(state.byHost, hostId),
    );
  const before = useRef(usable);
  useEffect(() => {
    if (before.current === usable) return;
    before.current = usable;
    latchStore().releaseAll(hostId);
  }, [usable, hostId]);
  useEffect(() => {
    latchStore().releaseExternallyManagedRefusal(hostId);
  }, [hostId]);
  useEffect(() => {
    if (registerRestartLikelyAt === null) return;
    const timer = setTimeout(
      () => {
        latchStore().releaseRegisterRestartLikely(hostId);
        void reread?.();
      },
      Math.max(
        0,
        registerRestartLikelyAt + REGISTER_RESTART_LATCH_MS - Date.now(),
      ),
    );
    return () => clearTimeout(timer);
  }, [hostId, registerRestartLikelyAt, reread]);
  useEffect(() => {
    if (deregisterAcceptedAt === null) return;
    const timer = setTimeout(
      () => {
        latchStore().releaseDeregisterAccepted(hostId);
        void reread?.();
      },
      Math.max(
        0,
        deregisterAcceptedAt + DEREGISTER_ACCEPTED_LATCH_MS - Date.now(),
      ),
    );
    return () => clearTimeout(timer);
  }, [hostId, deregisterAcceptedAt, reread]);
}

/** The registration that starts the computer's Traycer when its user logs in. */
export function ServiceGroup({
  host,
  control,
}: {
  host: HostState;
  control: HostControl;
}) {
  const { hostId, name, remote, live } = host;
  const { patch } = useHostWork(hostId);
  const refused = useHostServiceWriteLatchStore(
    (state) =>
      hostServiceWriteLatches(state.byHost, hostId).externallyManagedRefusal,
  );
  const degrade = overviewMethodDegrade(host.supports("host.service.status"));
  const reading = useCell(
    remote !== null && degrade === null ? (live?.service ?? null) : null,
  );
  if (degrade !== null)
    return <Note>{describeOverviewDegrade(degrade, name)}</Note>;
  const status = reading.failed ? null : reading.data;
  const ok = status?.outcome === "ok" ? status : null;
  const managedHere =
    ok?.state !== "externally-managed" &&
    status?.outcome !== "externally-managed" &&
    status?.outcome !== "cli-unavailable" &&
    !refused;
  const blocked =
    !host.canEdit ||
    control.pending ||
    remote === null ||
    (status === null && reading.loading);

  // Each lock starts when the request leaves and ends on an answer that rules
  // out a restart: a lost answer is what a restart or a shutdown looks like.
  const register = async () => {
    if (remote === null || live === null) return;
    patch({ register: true });
    latchStore().armRegisterRestartLikely(hostId);
    try {
      const answer = await rpc(remote, "host.service.register", {});
      latchStore().releaseRegisterRestartLikely(hostId);
      if (answer.outcome === "externally-managed")
        latchStore().armExternallyManagedRefusal(hostId);
      if (answer.outcome === "ok") {
        void live.service.reread();
        void live.status.reread();
      }
      toast(
        answer.outcome === "ok"
          ? { message: `Re-registered ${name}'s service`, tone: "success" }
          : {
              message: describeServiceRegisterFailure(answer, name),
              tone: "error",
            },
      );
    } catch (error) {
      if (mayHaveReachedHost(error))
        toast({
          message: `Lost contact with ${name} while re-registering — it is probably restarting.`,
        });
      else {
        latchStore().releaseRegisterRestartLikely(hostId);
        sayFailed(error, `Couldn't re-register ${name}'s service.`);
      }
    } finally {
      patch({ register: false });
    }
  };
  const deregister = async () => {
    if (remote === null) return;
    patch({ deregister: true });
    latchStore().armDeregisterAccepted(hostId);
    try {
      const answer = await rpc(remote, "host.service.deregister", {});
      if (answer.outcome === "accepted")
        latchStore().clearUpdateDispatch(hostId);
      else latchStore().releaseDeregisterAccepted(hostId);
      if (answer.outcome === "externally-managed")
        latchStore().armExternallyManagedRefusal(hostId);
      toast(
        answer.outcome === "accepted"
          ? {
              message: `Stopping ${name} and deregistering it`,
              tone: "success",
            }
          : {
              message: describeServiceDeregisterFailure(answer, name),
              tone: "error",
            },
      );
    } catch (error) {
      if (mayHaveReachedHost(error))
        toast({
          message: `Lost contact with ${name} while deregistering — it is probably shutting down.`,
        });
      else {
        latchStore().releaseDeregisterAccepted(hostId);
        sayFailed(error, "Couldn't deregister the service.");
      }
    } finally {
      patch({ deregister: false });
    }
  };

  return (
    <Group
      title="OS service"
      footer={ok === null ? null : `${ok.label} · ${ok.manifestPath}`}
    >
      <Row
        label="Service"
        detail={describeServiceState({
          status: status ?? undefined,
          loading: reading.loading,
          hostName: name,
        })}
      />
      {managedHere && host.supports("host.service.register") && (
        <Row
          label="Re-register"
          chevron={false}
          busy={control.registering}
          disabled={blocked}
          onPress={() =>
            confirmDestructive({
              title: "Re-register this host's OS service?",
              message: describeRegisterConfirm({
                hostName: name,
                settledBusy: host.busy.settled.busy,
                settledBusySessionCount: host.busy.settled.sessions,
                settledBusyBreakdown: host.busy.settled.breakdown,
              }),
              action: "Re-register",
              onConfirm: () => void register(),
            })
          }
        />
      )}
      {managedHere && host.supports("host.service.deregister") && (
        <Row
          label="Deregister"
          destructive
          busy={control.deregistering}
          disabled={blocked || ok?.state === "not-installed"}
          onPress={() =>
            confirmDestructive({
              title: "Deregister this host's OS service?",
              message: describeDeregisterConfirm(name, false),
              action: "Deregister",
              onConfirm: () => void deregister(),
            })
          }
        />
      )}
    </Group>
  );
}
