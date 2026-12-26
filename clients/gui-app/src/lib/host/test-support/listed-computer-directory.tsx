import type { ReactNode } from "react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { HostDirectoryReadingContext } from "@/hooks/host/use-host-directory-reading";

import { listedComputerReading } from "./listed-computer-entries";

/** Supplies the directory a surface reads reachability from. */
export function ListedComputerDirectory(props: {
  readonly entries: readonly HostDirectoryEntry[];
  readonly children: ReactNode;
}): ReactNode {
  return (
    <HostDirectoryReadingContext value={listedComputerReading(props.entries)}>
      {props.children}
    </HostDirectoryReadingContext>
  );
}
