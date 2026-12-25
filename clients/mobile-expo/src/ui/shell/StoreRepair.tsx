import { useEffect } from "react";
import { Alert } from "react-native";
import {
  closeLocalStoreRepair,
  useLocalStoreRepairStore,
} from "@/stores/local-store/local-store-repair-store";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import type { ComputerClient } from "../../client";
import { call } from "../../live/directory/rpc";
import { toast } from "./toast";

/** What a computer said when it would not open or repair its local store. */
export interface StoreRefusal {
  readonly message: string;
  readonly remedy: string;
}

/** Older computers refuse for a broken store and cannot repair it from here. */
export function repairsStore(computer: ComputerClient): boolean {
  return (
    (computer.remote?.unaryVersion("host.rebindLocalStore") ?? null) !== null
  );
}

/** Null once the store works again. The person must have agreed to it. */
export async function repairStore(
  computer: ComputerClient,
): Promise<StoreRefusal | null> {
  const { remote } = computer;
  if (remote === null) return null;
  const answer = await call(
    remote,
    "host.rebindLocalStore",
    { confirmOldHostStopped: true },
    null,
  );
  if (answer.status === "refused") return answer;
  // Everything read so far came from the store it no longer uses.
  await queryClient.invalidateQueries({
    queryKey: hostQueryKeys.scope(remote.hostId),
  });
  return null;
}

async function withComputer<Value>(
  computer: ComputerClient,
  hostId: string,
  use: (owner: ComputerClient) => Value | Promise<Value>,
): Promise<Value> {
  if (computer.remote?.hostId === hostId) return use(computer);
  if (!computer.borrow) throw new Error("This computer cannot be reached.");
  const { computer: owner, release } = await computer.borrow(hostId);
  try {
    return await use(owner);
  } finally {
    release();
  }
}

async function offerRepair(
  computer: ComputerClient,
  hostId: string,
  { message, remedy }: StoreRefusal,
): Promise<void> {
  const title = "Couldn’t create the task";
  const offered = await withComputer(computer, hostId, repairsStore).catch(
    () => false,
  );
  if (!offered) {
    Alert.alert(
      title,
      `${message} ${remedy}\n\nThis host can’t repair its own store from here. Follow the steps above on the computer itself.`,
    );
    return;
  }
  const run = async () => {
    try {
      const refusal = await withComputer(computer, hostId, repairStore);
      if (refusal !== null) await offerRepair(computer, hostId, refusal);
      else
        toast({
          message: "Local store repaired. Try creating the task again.",
          tone: "success",
        });
    } catch {
      toast({ message: "Couldn’t rebind the local store.", tone: "error" });
    }
  };
  Alert.alert(
    title,
    `${message} ${remedy}\n\nRebinding claims this data directory for this host. Confirm that no other Traycer host is using it. Rebinding while another host is writing could put your local data at risk.`,
    [
      { text: "Cancel", style: "cancel" },
      {
        text: "Rebind local store",
        style: "destructive",
        onPress: () => void run(),
      },
    ],
  );
}

/** Asks about the repair a refused new task or bot leads to. */
export function StoreRepair({ computer }: { computer: ComputerClient }) {
  const pending = useLocalStoreRepairStore((state) => state.pending);
  useEffect(() => {
    if (pending === null) return;
    closeLocalStoreRepair();
    void offerRepair(computer, pending.hostId, pending.refusal);
  }, [computer, pending]);
  return null;
}
