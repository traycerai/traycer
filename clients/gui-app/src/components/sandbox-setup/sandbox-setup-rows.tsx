import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** One titled list on the Setup section. Each child is a row of it. */
export function SandboxSetupRows(props: {
  readonly title: string;
  /** Columns the rows share, each row a subgrid. Null: rows lay out alone. */
  readonly columns: string | null;
  readonly children: ReactNode;
}) {
  return (
    <section aria-label={props.title} className="flex min-w-0 flex-col gap-2">
      <h2 className="text-ui-sm font-semibold">{props.title}</h2>
      <SandboxSetupRowList columns={props.columns}>
        {props.children}
      </SandboxSetupRowList>
    </section>
  );
}

export function SandboxSetupRowList(props: {
  readonly columns: string | null;
  readonly children: ReactNode;
}) {
  return (
    <ul
      className={cn(
        "divide-y divide-border/60 rounded-lg border border-border/60 bg-foreground/3 text-ui-sm",
        props.columns,
      )}
    >
      {props.children}
    </ul>
  );
}

const dotTones = {
  success: "bg-success",
  warning: "bg-warning",
  destructive: "bg-destructive",
  quiet: "bg-muted-foreground",
} as const;

export function SandboxSetupDot(props: {
  readonly tone: keyof typeof dotTones;
  /** What the dot says to a screen reader; null when text beside it does. */
  readonly label: string | null;
}) {
  const { label } = props;
  return (
    <span
      role={label === null ? undefined : "img"}
      aria-hidden={label === null}
      aria-label={label ?? undefined}
      className={cn("size-2 shrink-0 rounded-full", dotTones[props.tone])}
    />
  );
}
