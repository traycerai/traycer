import { type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import {
  environmentLabel,
  type JoinedEnvironment,
} from "@/components/environments/environment-view";
import { canInstallComputer } from "@/hooks/environment/computer-placement";
import { scopedIdentity } from "@/hooks/environment/scoped-authn";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import { openMoveDialog } from "@/stores/settings/one-plan-move-store";
import {
  computerDestination,
  useComputerSources,
} from "../move/one-plan/scoped-computer-route";

export function ConnectionSelect(props: {
  homes: JoinedEnvironment[];
  value: JoinedEnvironment | undefined;
  select: (id: string) => void;
}) {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center sm:gap-4">
      <span className="text-ui-sm text-muted-foreground">Connect to</span>
      <Select
        value={props.value?.id ?? ""}
        onValueChange={props.select}
        disabled={!props.homes.length}
      >
        <SelectTrigger aria-label="Connect to" className="min-w-0 w-full">
          <SelectValue placeholder="Choose an environment" />
        </SelectTrigger>
        <SelectContent>
          {props.homes.map((home) => (
            <SelectItem key={home.id} value={home.id}>
              {environmentLabel(home)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function ConnectComputer(props: {
  hostId: string;
  name: string;
  target: JoinedEnvironment | undefined;
  selector: ReactNode;
}) {
  const { target, name, hostId } = props;
  const close = useAddHostDialogStore((state) => state.closeDialog);
  const { origin, pending, retry } = useComputerSources({ hostId, opening: 0 });
  const alreadyConnected =
    !!target && target.id === origin?.binding.boundEnvironmentId;
  const canConnect =
    origin &&
    target &&
    (alreadyConnected || target.capabilities.includes("moveComputerIn"));
  const connect = () => {
    if (!origin || !target || !canConnect) return;
    const identity = scopedIdentity(useAuthStore.getState().contextMetadata);
    if (
      !identity ||
      identity.directory !== origin.identity.directory ||
      !canInstallComputer(identity, target.id)
    )
      return;
    if (!alreadyConnected) {
      openMoveDialog({
        hostId,
        sourceEnvironmentId: origin.source.id,
        from: origin.binding.mode,
        to: computerDestination(target),
      });
    }
    close();
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle className="wrap-anywhere">Connect {name}</DialogTitle>
        <DialogDescription>
          Choose an environment for this computer.
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-4 text-ui-sm">
        {props.selector}
        {target ? (
          <dl className="grid gap-3 sm:grid-cols-[auto_minmax(0,1fr)]">
            <dt className="text-muted-foreground">Settings</dt>
            <dd className="wrap-anywhere">
              {name} will use {target.name}’s settings and sign-ins.
            </dd>
            <dt className="text-muted-foreground">Later</dt>
            <dd>Use Move to change its environment.</dd>
          </dl>
        ) : null}
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        {!origin && !pending ? (
          <Button onClick={retry}>Check again</Button>
        ) : (
          <Button disabled={!canConnect || pending} onClick={connect}>
            Connect
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
