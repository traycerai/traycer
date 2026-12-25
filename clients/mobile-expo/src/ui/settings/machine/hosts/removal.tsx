import { useState } from "react";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { toast } from "../../../shell/toast";
import { confirmDestructive, Group, Row } from "../../controls";
import { useSettings } from "../../frame";
import type { HostState } from "./state";
import { removeFromAccount } from "./work";

function teamOwned(host: HostScopeOption): boolean {
  const { entry } = host;
  const owner =
    host.item?.owner ??
    (entry !== null && isRemoteHostDirectoryEntry(entry) ? entry.owner : null);
  return owner === null ? host.kind === "machine" : owner.kind === "team";
}

/** Drops a computer from the account. A sandbox is destroyed instead. */
export function RemovalGroup({ host }: { host: HostState }) {
  const { account, back } = useSettings();
  const [removing, setRemoving] = useState(false);
  const { option, name, hostId } = host;
  if (
    account === null ||
    option === null ||
    option.sandbox !== null ||
    !option.registered ||
    teamOwned(option)
  )
    return null;
  const remove = async () => {
    setRemoving(true);
    try {
      await removeFromAccount(account, hostId);
      toast({ message: `Removed ${name} from this account`, tone: "success" });
      back();
      void host.refresh();
    } catch (error) {
      toast({
        message:
          error instanceof Error ? error.message : "Couldn't remove this host.",
        tone: "error",
      });
      setRemoving(false);
    }
  };
  return (
    <Group
      title="Danger zone"
      footer={`Removes ${name} from this account's host list and drops its presence. Nothing is uninstalled and no data is deleted.`}
    >
      <Row
        label="Remove from account"
        destructive
        busy={removing}
        disabled={!host.canEdit}
        onPress={() =>
          confirmDestructive({
            title: `Remove ${name} from this account?`,
            message: `${name} stops appearing in your host list and stops reporting presence. Nothing on that computer changes - Traycer stays installed and no agents, history or credentials are deleted. It won't rejoin on its own. Signing in again on that computer adds it back, with the same name and settings.`,
            action: "Remove from account",
            onConfirm: () => void remove(),
          })
        }
      />
    </Group>
  );
}
