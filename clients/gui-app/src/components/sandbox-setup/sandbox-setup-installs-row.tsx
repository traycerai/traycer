import { useState } from "react";
import { plural } from "@/lib/task-move/task-move-dependencies";
import type { SandboxSetupVersion } from "./sandbox-setup-account";
import {
  sandboxSetupInstalledTools,
  type SandboxSetupInstalledTool,
} from "./sandbox-setup-card-model";
import { SandboxSetupCardRow } from "./sandbox-setup-card-row";

export function SandboxSetupInstallsRow(props: {
  readonly content: SandboxSetupVersion["content"];
}) {
  const [open, setOpen] = useState(false);
  const tools = sandboxSetupInstalledTools(props.content);
  return (
    <SandboxSetupCardRow
      label="Installs"
      value={plural(tools.length, "tool", "tools")}
      action={null}
      body={tools.length === 0 ? null : <InstalledTools tools={tools} />}
      open={open}
      onOpenChange={setOpen}
      stickyHeader={false}
    />
  );
}

/**
 * On a narrow card each tool stands on its own line with its version, and its
 * repositories under it.
 */
function InstalledTools(props: {
  readonly tools: readonly SandboxSetupInstalledTool[];
}) {
  return (
    <table className="grid grid-cols-[minmax(0,max-content)_minmax(0,max-content)_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1 text-left text-ui-xs @md:pl-15 @max-md:-ml-3 @max-md:grid-cols-[minmax(0,max-content)_minmax(0,1fr)] @max-md:gap-x-2">
      <thead className="contents text-muted-foreground @max-md:block @max-md:sr-only">
        <tr className="contents">
          <th className="font-normal">Tool</th>
          <th className="font-normal">Version</th>
          <th className="font-normal">Repositories</th>
        </tr>
      </thead>
      <tbody className="contents">
        {props.tools.map(({ tool, version, repositories }) => (
          <tr key={`${tool} ${version}`} className="contents">
            <th scope="row" className="font-medium wrap-anywhere">
              {tool}
            </th>
            <td className="font-mono text-code-xs text-muted-foreground wrap-anywhere">
              {version}
            </td>
            <td className="wrap-anywhere @max-md:col-span-2 @max-md:pl-3 @max-md:text-muted-foreground @max-md:empty:hidden">
              {repositories.join(", ")}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
