import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  environmentLabel,
  type JoinedEnvironment,
} from "@/components/environments/environment-view";
import { ConnectorRowPanel } from "./connector-list-row";

const list = new Intl.ListFormat("en-GB");

interface AffectedHome {
  readonly home: JoinedEnvironment;
}

interface SharedActions<T extends AffectedHome> {
  readonly ownerRetire?: boolean;
  readonly affected: readonly T[];
  readonly home: JoinedEnvironment;
  readonly disconnectHere: (() => void) | null;
  readonly disconnectEverywhere: (() => void) | null;
}

function disconnectActions({
  home,
  affected,
  ownerRetire,
  disconnectHere,
  disconnectEverywhere,
}: SharedActions<AffectedHome>) {
  return {
    here: home.capabilities.includes("disconnectHere") ? disconnectHere : null,
    everywhere:
      affected.some((entry) => entry.home.id === home.id) &&
      (ownerRetire ??
        (home.capabilities.includes("retireEverywhere") &&
          affected.every((entry) =>
            entry.home.capabilities.includes("retireEverywhere"),
          )))
        ? disconnectEverywhere
        : null,
  };
}

export function ConnectorAudience({ every }: { every: boolean }) {
  return (
    <div className="grid min-w-0 gap-1 text-ui-xs">
      {every ? <strong>Available to every bot</strong> : null}
      <span className="text-muted-foreground">
        Bots listen only where you set them up.
      </span>
    </div>
  );
}

export function ConnectorDisconnectActions(
  props: SharedActions<AffectedHome> & {
    readonly busy: boolean;
    readonly hereEffect: string;
    readonly allEffect: string;
  },
) {
  const { here, everywhere } = disconnectActions(props);
  if (!here && !everywhere) return null;
  return (
    <ConnectorRowPanel>
      <Separator />
      <div className="grid gap-2 text-ui-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="grid gap-1">
            <span className="font-medium">{environmentLabel(props.home)}</span>
            <span className="text-ui-xs text-muted-foreground">
              {props.hereEffect}
            </span>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={props.busy || !here}
            onClick={here ?? undefined}
          >
            Remove here
          </Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="grid gap-1">
            <span className="font-medium">
              All {props.home.owner} environments
            </span>
            <span className="text-ui-xs text-muted-foreground">
              {props.allEffect}
            </span>
          </div>
          <Button
            variant="destructive"
            size="sm"
            disabled={props.busy || !everywhere}
            onClick={everywhere ?? undefined}
          >
            Disconnect everywhere
          </Button>
        </div>
      </div>
    </ConnectorRowPanel>
  );
}

interface SignInHome extends AffectedHome {
  readonly computers: readonly string[];
}

export function SharedSignInActions(
  props: SharedActions<SignInHome> & {
    readonly provider: string;
    readonly complete?: boolean;
  },
) {
  const { affected, home, provider } = props;
  const { here, everywhere: disconnectEverywhere } = disconnectActions(props);
  const [confirm, setConfirm] = useState(false);
  const confirming = confirm && disconnectEverywhere !== null;
  const computers = affected.reduce(
    (total, entry) => total + entry.computers.length,
    0,
  );

  const others = affected
    .filter((row) => row.home.id !== home.id)
    .map((row) => row.home.name);
  const count =
    computers === 1 ? "1 computer" : "All " + String(computers) + " computers";
  return (
    <section className="grid gap-3 rounded-lg border border-border/60 p-3 text-ui-sm">
      <span className="font-medium">Shared by {home.owner}</span>
      <div className="flex flex-wrap gap-2">
        {affected.map(({ home: entry }) => (
          <Badge
            key={entry.id}
            variant={entry.id === home.id ? "info" : "muted"}
          >
            {entry.name}
          </Badge>
        ))}
      </div>
      {home.capabilities.includes("disconnectHere") &&
      home.capabilities.includes("changeSettings") ? (
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border/60 pt-3">
          <p className="text-ui-xs text-muted-foreground">
            {home.name} stops using this sign-in.{" "}
            {others.length > 0 ? (
              <>
                {list.format(others)} {others.length === 1 ? "keeps" : "keep"}{" "}
                it.
              </>
            ) : null}
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={!here}
            onClick={here ?? undefined}
          >
            Disconnect here
          </Button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border/60 pt-3">
        <p className="text-ui-xs text-muted-foreground">
          {props.complete === false ? (
            <>All {home.owner} environments</>
          ) : (
            <>
              {count} in {list.format(affected.map((row) => row.home.name))}{" "}
              {computers === 1 ? "loses" : "lose"} access.
            </>
          )}
        </p>
        <Button
          variant="muted-destructive"
          size="sm"
          disabled={!disconnectEverywhere}
          onClick={() => setConfirm(true)}
        >
          Sign out everywhere
        </Button>
      </div>
      <Dialog open={confirming} onOpenChange={setConfirm}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Sign out of {provider} everywhere?</DialogTitle>
            <DialogDescription>
              {props.complete === false ? (
                <>All {home.owner} environments</>
              ) : (
                <>
                  {count} using {home.owner}’s sign-in will lose access to{" "}
                  {provider}.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <ul className="divide-y divide-border rounded-lg border border-border px-3 text-ui-sm">
            {affected.map((row) => (
              <li
                key={row.home.id}
                className="flex flex-wrap items-center justify-between gap-2 py-3"
              >
                <span>{environmentLabel(row.home)}</span>
                <span className="text-muted-foreground">
                  {row.computers.join(", ")}
                </span>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={!disconnectEverywhere}
              onClick={disconnectEverywhere ?? undefined}
            >
              Sign out everywhere
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
