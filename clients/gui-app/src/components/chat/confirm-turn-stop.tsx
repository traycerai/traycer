import {ConfirmDestructiveDialog} from "@/components/ui/confirm-destructive-dialog";

export function ConfirmTurnStop(props:{
  readonly open:boolean;
  readonly onOpenChange:(open:boolean)=>void;
  readonly onConfirm:()=>void;
}){
  return <ConfirmDestructiveDialog {...props}
              title="Stop this turn?"
              description="The agent will stop working on its current response."
              cascadeSummary={null}
              actionLabel="Stop"
              blockedReason={null}
              isPending={false}
            />;
}
