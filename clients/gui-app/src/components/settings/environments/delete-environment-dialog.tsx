import {
  Bot,
  Clock,
  Plug,
  KeyRound,
  Laptop,
  ListChecks,
  Server,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  environmentLabel,
  type JoinedEnvironment,
} from "@/components/environments/environment-view";

const actions = {
  tasks: { icon: ListChecks, label: "Move tasks" },
  bot: { icon: Bot, label: "Disconnect and move" },
  sandbox: { icon: Server, label: "Delete sandbox" },
  computer: { icon: Laptop, label: "Move computer" },
  secret: { icon: KeyRound, label: "Remove value" },
  install: { icon: Plug, label: "Remove here" },
  keeper: { icon: KeyRound, label: "Disconnect here" },
  pending: { icon: Clock, label: null },
};
export interface EnvironmentDependency {
  readonly id: string;
  readonly kind: keyof typeof actions;
  readonly summary: string;
  readonly action: React.ReactNode;
  readonly onResolve: (() => void) | null;
}

export function DeleteEnvironmentDialog(props: {
  readonly home: JoinedEnvironment;
  readonly dependencies: readonly EnvironmentDependency[];
  readonly canDelete: boolean;
  readonly pending: boolean;
  readonly onDelete: () => void;
  readonly onClose: () => void;
}) {
  const { home, dependencies } = props;
  if (home.isDefault || !home.capabilities.includes("delete")) return null;
  const empty = props.canDelete && !dependencies.length;
  return (
    <ConfirmDestructiveDialog
      open
      phoneSheet
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      onConfirm={props.onDelete}
      title={`Delete ${environmentLabel(home)}?`}
      isPending={props.pending}
      description={
        empty
          ? `${home.name} is empty. As a ${home.name} Editor, you can now delete it permanently.`
          : `Only ${home.name} Editors can delete ${home.name}, and only when it’s empty. If you leave now, your changes will stay.`
      }
      cascadeSummary={null}
      actionLabel="Delete"
      cancelLabel="Close"
      blockedReason={empty ? null : ""}
    >
      <ul className="max-h-[50dvh] overflow-auto divide-y divide-border/50 px-5 pb-3">
        {dependencies.map((item) => {
          const { icon: Icon, label } = actions[item.kind];
          return (
            <li
              key={item.kind + ":" + item.id}
              className="flex flex-wrap items-center gap-2 py-2 text-ui-sm"
            >
              <Icon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 wrap-anywhere">
                {item.summary}
              </span>
              {item.action ??
                (label && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!item.onResolve || props.pending}
                    onClick={item.onResolve ?? undefined}
                  >
                    {label}
                  </Button>
                ))}
            </li>
          );
        })}
      </ul>
    </ConfirmDestructiveDialog>
  );
}
