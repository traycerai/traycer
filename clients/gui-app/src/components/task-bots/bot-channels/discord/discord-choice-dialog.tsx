import type { ReactNode } from "react";
import { ArrowUpRight, ChevronRight, Plus } from "lucide-react";
import type { DiscordServer } from "@traycer/protocol/environment/connector-discord-bots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";

interface DiscordChoice {
  readonly key: string;
  readonly mark: ReactNode;
  readonly name: string;
  readonly onPick: () => void;
}

/** One question with a list to pick from, and a last row for something new. */
export function DiscordChoiceDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  /** What it was opened from. */
  readonly returnFocusTo: HTMLElement | null;
  /** In place of the list until its choices are read. */
  readonly unread: ReactNode;
  readonly choices: readonly DiscordChoice[];
  /** Holds the choices, for a lock that came on while it was open. */
  readonly locked: boolean;
  readonly other: {
    readonly name: string;
    /** Goes on in the browser. */
    readonly external: boolean;
    /** False for one that only leads elsewhere. */
    readonly locked: boolean;
    readonly onPick: () => void;
  };
}): ReactNode {
  const { onOpenChange, other } = props;
  const pick = (onPick: () => void) => (): void => {
    onOpenChange(false);
    onPick();
  };
  return (
    <Dialog open={props.open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-md"
        showCloseButton={false}
        returnFocusTo={props.returnFocusTo}
        aria-describedby={undefined}
      >
        <DialogTitle size="lg">{props.title}</DialogTitle>
        {props.unread ?? (
          <ul className="flex min-w-0 flex-col divide-y divide-border rounded-lg border">
            {props.choices.map((choice) => (
              <li key={choice.key} className="flex min-w-0">
                <ChoiceRow
                  mark={choice.mark}
                  name={choice.name}
                  end={<ChevronRight aria-hidden />}
                  disabled={props.locked}
                  onPick={pick(choice.onPick)}
                />
              </li>
            ))}
            <li className="flex min-w-0">
              <ChoiceRow
                mark={<Plus aria-hidden />}
                name={other.name}
                end={other.external ? <ArrowUpRight aria-hidden /> : null}
                disabled={other.locked}
                onPick={pick(other.onPick)}
              />
            </li>
          </ul>
        )}
        <div className="flex justify-end">
          <DialogClose asChild>
            <Button type="button" variant="ghost">
              Cancel
            </Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ChoiceRow(props: {
  readonly mark: ReactNode;
  readonly name: string;
  readonly end: ReactNode;
  readonly disabled: boolean;
  readonly onPick: () => void;
}): ReactNode {
  return (
    <button
      type="button"
      className="flex min-h-11 min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-left text-ui-sm font-medium text-foreground outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"
      disabled={props.disabled}
      onClick={props.onPick}
    >
      <span
        aria-hidden
        className="flex size-5 shrink-0 items-center justify-center text-muted-foreground [&>svg]:size-4"
      >
        {props.mark}
      </span>
      <span className="min-w-0 flex-1 truncate">{props.name}</span>
      {props.end}
    </button>
  );
}

/** "Which server?", for an environment that holds several. */
export function DiscordServerDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly returnFocusTo: HTMLElement | null;
  readonly servers: readonly DiscordServer[];
  readonly locked: boolean;
  /** Null for a server that is not connected yet. */
  readonly onPick: (server: DiscordServer | null) => void;
}): ReactNode {
  return (
    <DiscordChoiceDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="Which server?"
      returnFocusTo={props.returnFocusTo}
      unread={null}
      locked={props.locked}
      choices={props.servers.map((server) => ({
        key: server.serverId,
        mark: <ServerInitial name={server.name} />,
        name: server.name,
        onPick: () => props.onPick(server),
      }))}
      other={{
        name: "Another server",
        external: true,
        locked: props.locked,
        onPick: () => props.onPick(null),
      }}
    />
  );
}

/** Discord sends no picture with a server's name, so its first letter stands in. */
function ServerInitial({ name }: { readonly name: string }): ReactNode {
  return (
    <span className="flex size-5 items-center justify-center rounded-md bg-primary text-ui-xs font-semibold text-primary-foreground">
      {Array.from(name.trim())[0]?.toUpperCase()}
    </span>
  );
}
