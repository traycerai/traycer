/* oxlint-disable react/only-export-components -- Seam 6 exports LocalUpgradeCard and useLocalUpgradeCardShown from one module. */
import type { ReactNode } from "react";
import { ArrowRight, Cloud, Laptop, Server } from "lucide-react";
import { buildShortHostIds } from "@/components/settings/environments/environments-page-model";
import { useHostsRunningPersonal } from "@/components/settings/environment/use-hosts-running-configuration";
import { useLocalUpgradeCardShown } from "@/components/settings/move/one-plan/use-local-upgrade-card-shown";
import { Badge } from "@/components/ui/badge";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { Button } from "@/components/ui/button";
import { shortMachineName } from "@/lib/host/short-machine-name";
import {
  openMoveDialog,
  useOnePlanMoveStore,
} from "@/stores/settings/one-plan-move-store";

export { useLocalUpgradeCardShown };

export interface LocalUpgradeCardProps {
  readonly hostId: string;
  readonly hostName: string;
}

const PREVIEW_HOST_LIMIT = 3;

/**
 * The "Move to Personal… / Keep local settings" card of the prototype's upgrade
 * board. Renders null once dismissed.
 */
export function LocalUpgradeCard(props: LocalUpgradeCardProps): ReactNode {
  const { hostId, hostName } = props;
  const shown = useLocalUpgradeCardShown(hostId);
  const personal = useHostsRunningPersonal(shown);
  const keepLocal = useOnePlanMoveStore((state) => state.keepLocal);
  if (!shown) return null;

  const hostsKnown = personal.state === "ready" && !personal.thisComputerUnread;
  const inPersonal = hostsKnown ? personal.hosts : [];
  const preview = inPersonal.slice(0, PREVIEW_HOST_LIMIT);
  const extraCount = Math.max(0, inPersonal.length - preview.length);
  // Two computers can have one name: then each says its short id as well.
  const shortIds = buildShortHostIds([
    { hostId, name: hostName },
    ...inPersonal.filter((host) => host.hostId !== hostId),
  ]);
  const nameOf = (host: { hostId: string; name: string }): string => {
    const short = shortMachineName(host.name);
    const known = shortIds.get(host.hostId);
    return known?.isDuplicateName === true
      ? `${short} (${known.shortId})`
      : short;
  };
  const ownName = nameOf({ hostId, name: hostName });
  const names = preview.map(nameOf).join(", ");
  let description = "Personal shares one set between the computers you move.";
  if (inPersonal.length > 0) {
    const verb = inPersonal.length === 1 ? "shares" : "share";
    description = `${names}${extraCount > 0 ? ` and ${String(extraCount)} more` : ""} already ${verb} Personal. ${ownName} keeps its own settings until you move it.`;
  } else if (hostsKnown) {
    description = `Each computer keeps its own settings today. ${description}`;
  }

  return (
    <section
      className="flex flex-col gap-3.5 rounded-xl border border-primary/35 bg-card p-4"
      data-testid="local-upgrade-card"
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-ui font-semibold text-foreground">
          One setup for all your computers
        </h2>
        <p className="text-ui-sm text-muted-foreground">{description}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-foreground/5 px-3 py-2 text-ui-sm text-foreground">
            <Laptop
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <FullHostName name={hostName}>
              <span className="min-w-0 truncate font-medium">{ownName}</span>
            </FullHostName>
            <Badge variant="info" size="xs">
              Local
            </Badge>
          </div>
        </div>
        <ArrowRight
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-2 rounded-lg border border-border/60 bg-foreground/5 p-3">
          <div className="flex items-center gap-2">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary">
              <Cloud className="size-4" aria-hidden="true" />
            </span>
            <span className="text-ui-sm font-semibold text-foreground">
              Personal
            </span>
          </div>
          {inPersonal.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              {preview.map((host) => (
                <div
                  key={host.hostId}
                  className="flex items-center gap-2 rounded-md border border-border/60 bg-card px-2.5 py-1.5 text-ui-xs text-foreground"
                >
                  {host.kind === "sandbox" ? (
                    <Server
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  ) : (
                    <Laptop
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  )}
                  <FullHostName name={host.name}>
                    <span className="min-w-0 truncate">{nameOf(host)}</span>
                  </FullHostName>
                </div>
              ))}
              {extraCount > 0 ? (
                <span className="text-ui-xs text-muted-foreground">
                  {`${String(extraCount)} more`}
                </span>
              ) : null}
            </div>
          ) : null}
          {hostsKnown && inPersonal.length === 0 ? (
            <span className="text-ui-xs text-muted-foreground">
              No hosts yet
            </span>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          data-testid="local-upgrade-move"
          onClick={() =>
            openMoveDialog({
              hostId,
              from: "local",
              to: { kind: "personal" },
            })
          }
        >
          Move to Personal…
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="local-upgrade-keep-local"
          onClick={() => keepLocal(hostId)}
        >
          Keep local settings
        </Button>
        <span className="ml-auto text-ui-xs text-muted-foreground">
          Nothing moves until you confirm.
        </span>
      </div>
    </section>
  );
}

/** The card says the short name; this says the whole one. */
function FullHostName(props: {
  readonly name: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.name}
      side="bottom"
      sideOffset={undefined}
      align={undefined}
    >
      {props.children}
    </TooltipWrapper>
  );
}
