import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useHostClient } from "@/lib/host";
import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import {
  useEnvironmentSecretsWriter,
  useSecretsReachComputers,
} from "@/hooks/environment/team/use-environment-secret-access";
import {
  useCanEditConfiguration,
  useConfigurationSource,
} from "../environment/configuration-source";
import type { ItemContext } from "../environment/scoped-items";
import { AddSecretDialog } from "./add-secret-dialog";
import { SecretComputersContext } from "./secret-computers";

interface Props {
  ctx: ItemContext;
  onCreated: (name: string) => void;
}

export function ScopedSecretCreate({ ctx, onCreated }: Props) {
  const source = useConfigurationSource();
  if (
    !ctx.writable ||
    !ctx.home.capabilities.includes("changeSettings") ||
    source.kind !== "pool" ||
    source.environmentId !== ctx.home.id
  )
    return null;
  return <CreateDialog onCreated={onCreated} />;
}

function CreateDialog({ onCreated }: Pick<Props, "onCreated">) {
  const [open, setOpen] = useState(false);
  const client = usePoolTierHostClient(useHostClient());
  const canEdit = useCanEditConfiguration();
  const writer = useEnvironmentSecretsWriter(client, canEdit);
  const reach = useSecretsReachComputers(client);
  if (!writer.enabled) return null;
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        Add secret
      </Button>
      {open ? (
        <SecretComputersContext value={{ reach, byId: null }}>
          <AddSecretDialog
            open
            client={client}
            prefill={null}
            onOpenChange={setOpen}
            onCreated={onCreated}
          />
        </SecretComputersContext>
      ) : null}
    </>
  );
}
