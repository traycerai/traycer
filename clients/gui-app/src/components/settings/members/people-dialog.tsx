import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SETTINGS_REFUSED_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
import { CANCEL_LABEL, RETRY_LABEL } from "./copy";

export function PeopleFailure({ retry }: { retry: (() => void) | null }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 text-ui-sm text-destructive"
    >
      {SETTINGS_REFUSED_MESSAGE}
      {retry ? (
        <Button size="sm" variant="outline" onClick={retry}>
          {RETRY_LABEL}
        </Button>
      ) : null}
    </div>
  );
}

export function PeopleDialog(props: {
  title: string;
  description: string;
  children: ReactNode;
  onClose: () => void;
  confirm?: string;
  onConfirm?: (() => void) | null;
  busy?: boolean;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !props.busy) props.onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          <DialogDescription>{props.description}</DialogDescription>
        </DialogHeader>
        {props.children}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={props.busy}
            onClick={props.onClose}
          >
            {CANCEL_LABEL}
          </Button>
          {props.confirm ? (
            <Button
              disabled={props.busy || !props.onConfirm}
              onClick={props.onConfirm ?? undefined}
            >
              {props.busy ? (
                <AgentSpinningDots
                  className={undefined}
                  testId={undefined}
                  variant={undefined}
                  tone="inherit"
                />
              ) : null}
              {props.confirm}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
