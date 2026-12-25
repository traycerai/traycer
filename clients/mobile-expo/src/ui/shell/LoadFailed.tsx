import { useState } from "react";
import { Alert, ScrollView } from "react-native";
import {
  clockCanMakeValidBearersLookExpired,
  describeClockOffset,
} from "@traycer-clients/shared/clock/server-time-offset-tracker";
import { useServerClockSkew } from "@/lib/clock/use-server-clock-skew";
import {
  allowsHostUpdateGuidance,
  describeVersionSkew,
} from "@/lib/host/version-skew-copy";
import type { SnapshotFetchError } from "@/stores/epics/open-epic/runtime/epic-runtime-projection";
import type { ComputerClient } from "../../client";
import { EmptyState, PrimaryButton } from "./controls";
import { repairsStore, repairStore, type StoreRefusal } from "./StoreRepair";
import { toast } from "./toast";

/** A task its computer would not open, in place of the task's page. */
export function LoadFailed({
  computer,
  refusal,
  retry,
}: {
  computer: ComputerClient;
  refusal: SnapshotFetchError;
  retry: () => void;
}) {
  const clock = useServerClockSkew();
  // With the clock ahead, the refusal is only what the clock led to.
  if (clockCanMakeValidBearersLookExpired(clock) && clock.offsetMs !== null)
    return (
      <Problem
        title="System clock is incorrect"
        detail={`This device’s clock is ${describeClockOffset(clock.offsetMs)}, so Traycer’s sign-in is rejected. Correct the clock and this reconnects on its own.`}
        retry={retry}
      />
    );
  if (refusal.code === "LOCAL_STORE_UNAVAILABLE")
    return <BrokenStore computer={computer} refusal={refusal} retry={retry} />;
  return (
    <Problem
      title={
        skewTitle(refusal, computer.remote?.hostId ?? null) ??
        "Couldn’t load this task"
      }
      detail={refusal.message}
      retry={retry}
    />
  );
}

function skewTitle(
  { code, upgradeGuidance }: SnapshotFetchError,
  hostId: string | null,
): string | null {
  if (code !== "INCOMPATIBLE") return null;
  const { title, direction } = describeVersionSkew({
    hostAppVersion: null,
    clientAppVersion: null,
    guidance: upgradeGuidance,
  });
  return direction === "host-outdated" && !allowsHostUpdateGuidance(hostId)
    ? null
    : title;
}

function Problem({
  title,
  detail,
  retry,
  children,
}: {
  title: string;
  detail: string;
  retry: () => void;
  children?: React.ReactNode;
}) {
  return (
    <ScrollView
      contentContainerStyle={{ flexGrow: 1, justifyContent: "center" }}
    >
      <EmptyState
        symbol="exclamationmark.triangle"
        title={title}
        detail={detail}
        action={{ label: "Try again", onPress: retry }}
      >
        {children}
      </EmptyState>
    </ScrollView>
  );
}

function BrokenStore({
  computer,
  refusal,
  retry,
}: {
  computer: ComputerClient;
  refusal: SnapshotFetchError;
  retry: () => void;
}) {
  const [refused, setRefused] = useState<StoreRefusal | null>(null);
  const [busy, setBusy] = useState(false);
  const repair = async () => {
    setBusy(true);
    try {
      const answer = await repairStore(computer);
      setRefused(answer);
      if (answer === null) retry();
    } catch {
      toast({ message: "Couldn’t rebind the local store.", tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  const confirm = () =>
    Alert.alert(
      "Rebind this local store?",
      "Confirm that no other Traycer host is using this data directory. Rebinding while another host is writing could put your local data at risk.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "I’ve stopped the other host",
          style: "destructive",
          onPress: () => void repair(),
        },
      ],
    );
  const detail = [
    refused?.message ?? refusal.message,
    refused?.remedy ?? refusal.localStoreRemedy,
  ]
    .filter((part) => part?.trim())
    .join("\n\n");
  return (
    <Problem title="Couldn’t load this task" detail={detail} retry={retry}>
      {repairsStore(computer) && (
        <PrimaryButton
          kind="secondary"
          label="Rebind local store"
          busy={busy}
          onPress={confirm}
        />
      )}
    </Problem>
  );
}
