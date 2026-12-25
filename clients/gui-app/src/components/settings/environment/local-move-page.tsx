import { useHostLease } from "@/hooks/host/use-host-lease";
import type { ReactNode } from "react";
import { SANDBOXES } from "@/components/settings/environment/sandboxes-page.definitions";
import { STORAGE } from "@/components/settings/environment/storage-page.definitions";
import { MCP_SERVERS } from "@/components/settings/panels/mcp-servers.definitions";
import { SECRETS } from "@/components/settings/panels/secrets.definitions";
import { MoveProgressLine } from "@/components/settings/move/move-progress-line";
import { hostSettingsCardState } from "@/components/settings/panels/host-overview-settings-card-model";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import {
  HostMinimumVersionGate,
  UnreachableNotice,
} from "@/components/settings/host-scope/host-scope-gate";
import {
  hostReadsAway,
  hostScopeNeedsUpdate,
} from "@/components/settings/host-scope/host-scope-status";
import { usePersonalHostScope } from "@/components/settings/host-scope/use-host-scope";
import { Button } from "@/components/ui/button";
import { useEnvironmentStatusRead } from "@/hooks/environment/use-environment-reads";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { openMoveDialog } from "@/stores/settings/one-plan-move-store";

interface LocalMovePageCopy {
  readonly title: string;
  readonly description: string;
  /** What the page gives, in one line. */
  readonly gain: string;
  /** What moving the computer adds on it. */
  readonly afterMove: (hostName: string) => string;
}

/**
 * The pages a computer that has not moved has none of: a cloud
 * configuration's. `PAGES_HIDDEN_BY_PICK` leaves them out of the rail under a
 * Local pick; opened there all the same, by a link or a restored tab, they
 * show this move offer.
 */
const LOCAL_MOVE_PAGES: ReadonlyMap<SettingsSectionId, LocalMovePageCopy> =
  new Map<SettingsSectionId, LocalMovePageCopy>([
    [
      "mcp-servers",
      {
        title: MCP_SERVERS.page.label,
        description: MCP_SERVERS.page.description,
        gain: "Connectors are kept in an environment, not on a computer.",
        afterMove: (hostName) =>
          `Move ${hostName} to Personal to use Personal's connectors here. ${hostName}'s own MCP servers are under Providers.`,
      },
    ],
    [
      "secrets",
      {
        title: SECRETS.page.label,
        description: SECRETS.page.description,
        gain: "Secrets are kept in an environment, not on a computer.",
        afterMove: (hostName) =>
          `Move ${hostName} to Personal to see Personal's secrets here.`,
      },
    ],
    [
      "sandboxes",
      {
        title: SANDBOXES.page.label,
        description: SANDBOXES.page.description,
        gain: "You can start a sandbox from any task now.",
        afterMove: (hostName) =>
          `Move ${hostName} to Personal and your sandboxes get the settings you set up here, and agents on ${hostName} can start sandboxes too.`,
      },
    ],
    [
      "storage",
      {
        title: STORAGE.page.label,
        description: STORAGE.page.description,
        gain: "Keep agents in the cloud instead of on disk, and clear out tasks nobody has used.",
        afterMove: (hostName) =>
          `Move ${hostName} to Personal to choose this once for every computer you use.`,
      },
    ],
  ]);

/**
 * `section`'s page under the Environment pick: on a Local pick, the pages of
 * `LOCAL_MOVE_PAGES` are this offer in place of their panel; every other page
 * (including Skills), and every page on any other pick, is `children`.
 */
export function LocalMovePageOr(props: {
  readonly section: SettingsSectionId;
  readonly children: ReactNode;
}): ReactNode {
  const pick = useEnvironmentPick();
  const copy = LOCAL_MOVE_PAGES.get(props.section);
  if (pick.kind !== "local" || copy === undefined) return props.children;
  return (
    <LocalMovePage copy={copy} hostId={pick.hostId} hostName={pick.hostName} />
  );
}

function LocalMovePage(props: {
  readonly copy: LocalMovePageCopy;
  readonly hostId: string;
  readonly hostName: string;
}): ReactNode {
  const { copy, hostId, hostName } = props;
  // The page sits outside the frame, so it reads the picked computer's scope
  // itself: while that computer is away its status is not read again, and
  // the away notice takes the place of the offer. `unreachable` also covers
  // a computer below the minimum version: a reachable one is asked to update;
  // one the HOSTS list shows offline and not serving here is away whatever
  // its version.
  const scope = usePersonalHostScope();
  const lease = useHostLease(scope.host === null ? null : scope.host.hostId);
  const away =
    scope.status === "unreachable" &&
    scope.host !== null &&
    (hostReadsAway(scope.host, lease) || !hostScopeNeedsUpdate(scope.host));
  const progress = useMoveProgress(hostId, hostName, !away);
  if (progress === null && away) {
    return (
      <SettingsPanelShell title={copy.title} description={copy.description}>
        <UnreachableNotice scope={scope} host={scope.host} retry={null} />
      </SettingsPanelShell>
    );
  }
  const page = (
    <SettingsPanelShell title={copy.title} description={copy.description}>
      <div
        className="flex flex-col items-start gap-3 p-5 text-ui-sm"
        data-testid="local-move-page"
      >
        <p className="max-w-[64ch] font-medium">{copy.gain}</p>
        {progress ?? (
          <>
            <p className="max-w-[64ch] text-muted-foreground">
              {copy.afterMove(hostName)}
            </p>
            <Button
              type="button"
              size="sm"
              data-testid="local-move-page-move"
              onClick={() =>
                openMoveDialog({
                  hostId,
                  from: "local",
                  to: { kind: "personal" },
                })
              }
            >
              Move to Personal
            </Button>
          </>
        )}
      </div>
    </SettingsPanelShell>
  );
  return progress === null ? (
    <HostMinimumVersionGate host={scope.host}>{page}</HostMinimumVersionGate>
  ) : (
    page
  );
}

/**
 * While the computer's move runs, or once it stopped, the line the Overview's
 * settings card shows (`MoveProgressLine`), read from that computer's own
 * `environment.status`; `null` otherwise, where the page offers the move.
 * With `live` off (the computer is away) the status is not read again, and
 * the last answer it gave stays on screen.
 */
function useMoveProgress(
  hostId: string,
  hostName: string,
  live: boolean,
): ReactNode {
  const client = useHostClientForHostId(hostId);
  const status = useEnvironmentStatusRead(client, hostId, live);
  if (client === null || status.data === null) return null;
  const state = hostSettingsCardState(status.data);
  if (state.kind !== "moving" && state.kind !== "move_stopped") return null;
  return (
    <MoveProgressLine
      client={client}
      hostId={hostId}
      hostName={hostName}
      status={status.data}
      progress={state}
    />
  );
}
