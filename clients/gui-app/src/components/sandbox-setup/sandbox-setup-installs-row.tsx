import { Fragment, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { useSandboxSetupVersion } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { plural } from "@/lib/task-move/task-move-dependencies";
import { cn } from "@/lib/utils";
import type { SandboxSetupVersion } from "./sandbox-setup-account";
import {
  sandboxSetupComparedVersionId,
  sandboxSetupInstalledTools,
  sandboxSetupSavedTools,
  sandboxSetupToolChanges,
  type SandboxSetupInstalledTool,
} from "./sandbox-setup-card-model";
import { SandboxSetupCardRow } from "./sandbox-setup-card-row";

export function SandboxSetupInstallsRow(props: {
  readonly source?: string | null;
  readonly environmentId: string;
  readonly version: SandboxSetupVersion;
}) {
  const { environmentId, version } = props;
  const [open, setOpen] = useState(false);
  // Only marks tools as new: the row draws without it, and a failed read
  // leaves the marks out.
  const base = useSandboxSetupVersion(
    environmentId,
    sandboxSetupComparedVersionId(version),
  );
  const tools = sandboxSetupInstalledTools(
    version.content,
    sandboxSetupSavedTools(version, base.data),
  );
  const packages = version.content.card.systemPackages ?? [];
  if (version.os === "macos" && (tools.length > 0 || packages.length > 0)) {
    const installed = [
      ...tools.map((tool) => `${tool.tool} ${tool.version}`),
      ...packages,
    ];
    const note =
      version.state === "ready" && props.source
        ? `${props.source} already has them: they were installed there while the proposal was checked, and Discard does not remove them.`
        : packagesNotes[version.state];
    return (
      <SandboxSetupCardRow
        stacked
        label="Installs"
        value={installed.join(" · ")}
        action={null}
        body={
          <p className="text-ui-xs text-muted-foreground wrap-anywhere @md:pl-15">
            {note}
          </p>
        }
        open={open}
        onOpenChange={setOpen}
        stickyHeader={false}
      />
    );
  }
  return (
    <SandboxSetupCardRow
      label="Installs"
      stacked={version.os === "macos"}
      value={<InstallsSummary tools={tools} packages={packages.length} />}
      action={null}
      body={
        tools.length === 0 && packages.length === 0 ? null : (
          <div className="flex flex-col gap-3 @md:pl-15 @max-md:-ml-3">
            {tools.length === 0 ? null : <InstalledTools tools={tools} />}
            {packages.length === 0 ? null : (
              <SystemPackages packages={packages} state={version.state} />
            )}
          </div>
        )
      }
      open={open}
      onOpenChange={setOpen}
      stickyHeader={false}
    />
  );
}

/** Each part wraps whole: "node 26 → 24" never breaks across lines. */
function InstallsSummary(props: {
  readonly tools: readonly SandboxSetupInstalledTool[];
  readonly packages: number;
}) {
  const changes = sandboxSetupToolChanges(props.tools);
  return (
    <>
      {plural(props.tools.length, "tool", "tools")}
      {changes.map((change, index) => (
        <Fragment key={change}>
          {index === 0 ? ": " : " "}
          <span className="inline-block">
            {change}
            {index === changes.length - 1 ? "" : ","}
          </span>
        </Fragment>
      ))}
      {props.packages === 0 ? null : (
        <>
          <span className="text-muted-foreground"> · </span>
          <span className="inline-block">
            {plural(props.packages, "OS package", "OS packages")}
          </span>
        </>
      )}
    </>
  );
}

/**
 * On a narrow card each tool stands on its own line with its version, and the
 * rest under it.
 */
function InstalledTools(props: {
  readonly tools: readonly SandboxSetupInstalledTool[];
}) {
  const sourced = props.tools.some(
    ({ unpinned, versionFrom }) => unpinned || versionFrom !== null,
  );
  const detail =
    "wrap-anywhere @max-md:col-span-2 @max-md:pl-3 @max-md:empty:hidden";
  return (
    <table
      className={cn(
        "grid items-baseline gap-x-4 gap-y-1 text-left text-ui-xs @max-md:grid-cols-[minmax(0,max-content)_minmax(0,1fr)] @max-md:gap-x-2",
        sourced
          ? "@md:grid-cols-[minmax(0,max-content)_minmax(0,max-content)_minmax(0,1.3fr)_minmax(0,1fr)]"
          : "@md:grid-cols-[minmax(0,max-content)_minmax(0,max-content)_minmax(0,1fr)]",
      )}
    >
      <thead className="contents text-muted-foreground @max-md:block @max-md:sr-only">
        <tr className="contents">
          <th className="font-normal">Tool</th>
          <th className="font-normal">Version</th>
          {sourced ? <th className="font-normal">Version comes from</th> : null}
          <th className="font-normal">Repositories</th>
        </tr>
      </thead>
      <tbody className="contents">
        {props.tools.map((installed) => (
          <tr
            key={`${installed.tool} ${installed.version}`}
            className="contents"
          >
            <th scope="row" className="font-medium wrap-anywhere">
              {installed.tool}
            </th>
            <td className="font-mono text-code-xs text-muted-foreground wrap-anywhere">
              <ToolVersion installed={installed} />
            </td>
            {sourced ? (
              <td
                className={cn(
                  detail,
                  installed.unpinned
                    ? "text-warning-foreground"
                    : "@max-md:text-muted-foreground",
                )}
              >
                {installed.unpinned
                  ? "Unpinned: the newest release at each build"
                  : installed.versionFrom}
              </td>
            ) : null}
            <td className={cn(detail, "@max-md:text-muted-foreground")}>
              {installed.repositories.join(", ")}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ToolVersion(props: { readonly installed: SandboxSetupInstalledTool }) {
  const { version, replaces, isNew } = props.installed;
  if (replaces !== null)
    return (
      <>
        {replaces} → {version}{" "}
        <span className="text-info-foreground">changed</span>
      </>
    );
  if (!isNew) return version;
  return (
    <>
      {version} <span className="text-success-foreground">+ new</span>
    </>
  );
}

/** Only the chat a proposal was made in, on its sandbox, shows it `ready`. */
const packagesNotes: Record<SandboxSetupVersion["state"], string> = {
  ready:
    "This sandbox already has them: they were installed here while the proposal was checked, and Discard does not remove them.",
  sent: "The sandbox it was proposed on already has them: they were installed there while the proposal was checked, and stay there if it is not saved.",
  approved:
    "The sandbox it was proposed on already has them: they were installed there while the proposal was checked.",
  discarded:
    "The sandbox it was proposed on still has them: they were installed there while the proposal was checked.",
};

function SystemPackages(props: {
  readonly packages: readonly string[];
  readonly state: SandboxSetupVersion["state"];
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-ui-xs text-muted-foreground">
      <div>OS packages, for new sandboxes</div>
      <ul className="flex min-w-0 flex-wrap gap-1.5">
        {props.packages.map((name) => (
          <li key={name} className="flex max-w-full min-w-0">
            <Badge variant="outline" className="max-w-full">
              <span className="truncate">{name}</span>
            </Badge>
          </li>
        ))}
      </ul>
      <p>{packagesNotes[props.state]}</p>
    </div>
  );
}
