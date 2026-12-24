import { GitBranch } from "lucide-react";
import {
  sandboxSetupRepositoryKey,
  type SandboxSetupRepository,
} from "./sandbox-setup-account";
import {
  approvedSetupFailed,
  type PlatformSetupSettings,
} from "./sandbox-setup-platforms";
import { SandboxSetupDot, SandboxSetupRows } from "./sandbox-setup-rows";

const repositoryTones = {
  Waiting: "warning",
  "Build failed": "destructive",
  Included: "success",
} as const;

type RepositoryState = keyof typeof repositoryTones;

/** The repositories the setup covers, one row each across the platforms. */
export function SandboxSetupRepositories(props: {
  readonly platforms: readonly PlatformSetupSettings[];
}) {
  const { platforms } = props;
  const rows = new Map<
    string,
    { readonly name: string; readonly state: RepositoryState }
  >();
  const place = (
    repositories: readonly SandboxSetupRepository[],
    state: RepositoryState,
  ) => {
    for (const repository of repositories)
      rows.set(sandboxSetupRepositoryKey(repository), {
        name: `${repository.owner}/${repository.repo}`,
        state,
      });
  };
  // A later state replaces an earlier one, on any platform.
  for (const { settings } of platforms)
    place(
      settings.waitingRepositories ??
        settings.waiting.flatMap(({ repositories }) => repositories),
      "Waiting",
    );
  for (const { settings } of platforms)
    place(settings.running?.repositories ?? [], "Included");
  for (const platform of platforms)
    if (approvedSetupFailed(platform))
      place(platform.settings.approved?.repositories ?? [], "Build failed");
  if (rows.size === 0) return null;
  return (
    <SandboxSetupRows title="Repositories" columns={null}>
      {[...rows.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, { name, state }]) => (
          <li key={key} className="flex min-h-12 items-center gap-3 px-4 py-2">
            <GitBranch
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
            <span className="me-auto min-w-0 font-medium wrap-anywhere">
              {name}
            </span>
            <span className="flex shrink-0 items-center gap-2">
              <SandboxSetupDot tone={repositoryTones[state]} label={null} />
              {state}
            </span>
          </li>
        ))}
    </SandboxSetupRows>
  );
}
