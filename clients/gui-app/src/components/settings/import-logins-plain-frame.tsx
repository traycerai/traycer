import type { ReactNode } from "react";

// Keep exports component-only for Fast Refresh. PLAIN_IMPORT_LOGINS_FRAME
// assembles these elements for surfaces without a dialog.

export function PlainImportLoginsHeader(props: {
  readonly children: ReactNode;
}): ReactNode {
  return <div className="flex flex-col gap-1.5">{props.children}</div>;
}

export function PlainImportLoginsTitle(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <h2 className="text-ui-base leading-tight font-medium text-foreground">
      {props.children}
    </h2>
  );
}

export function PlainImportLoginsDescription(props: {
  readonly children: ReactNode;
}): ReactNode {
  return <p className="text-ui-sm text-muted-foreground">{props.children}</p>;
}

export function PlainImportLoginsFooter(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {props.children}
    </div>
  );
}
