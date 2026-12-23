import type { ReactNode } from "react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { HostDirectoryReadingContext } from "@/hooks/host/use-host-directory-reading";

/** Supplies the directory a surface reads reachability from. */
export function ListedComputerDirectory(props: {
  readonly entries: readonly HostDirectoryEntry[];
  readonly children: ReactNode;
}): ReactNode {
  return (
    <HostDirectoryReadingContext
      value={{ entries: props.entries, loading: false }}
    >
      {props.children}
    </HostDirectoryReadingContext>
  );
}
