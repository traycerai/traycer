import type { ReactElement, ReactNode } from "react";
import { Server, Monitor, Laptop, Users, Cloud, Check } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";

function EnvironmentRowIcon(props: {
  readonly tileKind: "personal" | "team" | "local";
  readonly hostIcon: "computer" | "sandbox" | null;
}): ReactNode {
  if (props.hostIcon === "sandbox") {
    return <Server className="size-4 shrink-0" />;
  }
  if (props.hostIcon === "computer") {
    return <Monitor className="size-4 shrink-0" />;
  }
  if (props.tileKind === "local") {
    return <Laptop className="size-4 shrink-0" />;
  }
  if (props.tileKind === "team") {
    return <Users className="size-4 shrink-0" />;
  }
  return <Cloud className="size-4 shrink-0" />;
}

function listRowTileClass(tileKind: "personal" | "team" | "local"): string {
  if (tileKind === "local") return "bg-foreground/8 text-foreground";
  if (tileKind === "team") return "bg-info/15 text-info-foreground";
  return "bg-primary/12 text-primary";
}

export function EnvironmentListRow(props: {
  readonly wrapText?: boolean;
  readonly defaultBadge?: string | undefined;
  readonly testId: string;
  readonly selected: boolean;
  readonly isActiveEnv: boolean;
  readonly localLabel: string | null;
  readonly tileKind: "personal" | "team" | "local";
  readonly hostIcon: "computer" | "sandbox" | null;
  readonly title: string | ReactElement;
  readonly shortId: string | null;
  readonly subtitle: string;
  readonly trailingAction: ReactNode;
  readonly onSelect: () => void;
}): ReactNode {
  const tileClass = cn(
    "flex size-7 shrink-0 items-center justify-center rounded-md",
    listRowTileClass(props.tileKind),
  );
  return (
    <div
      className={cn(
        "@container/env-row flex min-w-0 flex-wrap items-center gap-2 rounded-lg px-2 py-1.5 transition-colors",
        props.selected
          ? "bg-accent text-accent-foreground"
          : "hover:bg-accent/50",
      )}
    >
      <button
        type="button"
        data-testid={props.testId}
        aria-pressed={props.selected}
        onClick={props.onSelect}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
          props.localLabel !== null &&
            "@max-[15rem]/env-row:grid @max-[15rem]/env-row:grid-cols-[auto_minmax(0,1fr)_auto] @max-[15rem]/env-row:gap-y-1",
        )}
      >
        <span
          className={cn(
            tileClass,
            props.wrapText && "@max-[15rem]/env-row:hidden",
          )}
          aria-hidden
        >
          <EnvironmentRowIcon
            tileKind={props.tileKind}
            hostIcon={props.hostIcon}
          />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={cn(
              "flex min-w-0 items-center gap-1.5",
              props.wrapText && "flex-wrap gap-y-1",
            )}
          >
            {typeof props.title === "string" ? (
              <TruncatedTextWithTooltip
                text={props.title}
                className={cn(
                  "min-w-0 text-ui-sm font-medium text-foreground",
                  props.wrapText ? "wrap-anywhere" : "truncate",
                )}
              />
            ) : (
              <span className="min-w-0 text-ui-sm font-medium text-foreground">
                {props.title}
              </span>
            )}
            {props.defaultBadge ? (
              <Badge size="xs" variant="muted">
                {props.defaultBadge}
              </Badge>
            ) : null}
            {props.shortId === null ? null : (
              <span className="shrink-0 font-mono text-ui-xs text-muted-foreground">
                {props.shortId}
              </span>
            )}
          </span>
          <span
            className={cn(
              "min-w-0 text-ui-xs text-muted-foreground",
              props.wrapText ? "wrap-anywhere" : "truncate",
            )}
          >
            {props.subtitle}
          </span>
        </span>
        {props.localLabel !== null ? (
          <Badge
            variant="secondary"
            size="xs"
            className="@max-[15rem]/env-row:order-last @max-[15rem]/env-row:col-start-2 @max-[15rem]/env-row:col-end-4"
          >
            {props.localLabel}
          </Badge>
        ) : null}
        {props.isActiveEnv ? (
          <span
            aria-label="Current environment"
            className="shrink-0 text-primary"
          >
            <Check className="size-3.5" aria-hidden />
          </span>
        ) : null}
      </button>
      {props.trailingAction}
    </div>
  );
}
