import type { ReactNode } from "react";

/** What stands in the script box where there is no script to draw. */
export function SandboxSetupBoxNotice(props: {
  readonly message: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-h-56 flex-col items-center justify-center gap-3 px-6 text-center text-ui-sm">
      <p className="text-muted-foreground">{props.message}</p>
      {props.children}
    </div>
  );
}
