import type { ComponentProps, ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  environmentLabel,
  type EnvironmentName,
} from "@/components/environments/environment-view";
import { HostSwitcherNewSandbox } from "../host-scope/host-switcher-new-sandbox";

export function NewSandboxElsewhere(
  props: {
    readonly home: EnvironmentName;
    readonly sandboxName: string;
    readonly onClose: () => void;
  } & (
    | {
        readonly composer: ComponentProps<
          typeof HostSwitcherNewSandbox
        >["composer"];
      }
    | { readonly children: ReactNode }
  ),
) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New sandbox in another environment</DialogTitle>
          <DialogDescription>
            {props.sandboxName} stays in {environmentLabel(props.home)} with its
            files.
          </DialogDescription>
        </DialogHeader>
        {"composer" in props ? (
          <HostSwitcherNewSandbox
            composer={props.composer}
            disabled={false}
            onDismiss={props.onClose}
          />
        ) : (
          props.children
        )}
      </DialogContent>
    </Dialog>
  );
}
