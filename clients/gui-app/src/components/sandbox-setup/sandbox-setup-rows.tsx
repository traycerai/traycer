import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** One titled list on the Setup section. Each child is a row of it. */
export function SandboxSetupRows(props: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section aria-label={props.title} className="flex min-w-0 flex-col gap-2">
      <h2 className="text-ui-sm font-semibold">{props.title}</h2>
      <ul className="divide-y divide-border/60 rounded-lg border border-border/60 bg-foreground/3 text-ui-sm">
        {props.children}
      </ul>
    </section>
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
}) {
  return (
    <span
      aria-hidden
      className={cn("size-2 shrink-0 rounded-full", dotTones[props.tone])}
    />
  );
}
