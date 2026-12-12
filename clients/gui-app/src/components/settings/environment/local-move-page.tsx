import { useHostLease } from "@/hooks/host/use-host-lease";
import type { ReactNode } from "react";
import { SANDBOXES } from "@/components/settings/environment/sandboxes-page.definitions";
import { STORAGE } from "@/components/settings/environment/storage-page.definitions";
import { MoveProgressLine } from "@/components/settings/move/move-progress-line";
import { hostSettingsCardState } from "@/components/settings/panels/host-overview-settings-card-model";
import { MCP_SERVERS } from "@/components/settings/panels/mcp-servers.definitions";
import { SKILLS } from "@/components/settings/panels/skills.definitions";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { UnreachableNotice } from "@/components/settings/host-scope/host-scope-gate";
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
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";

interface LocalMovePageCopy {
  readonly title: string;
  readonly description: string;
  /** What the page gives, in one line. */
  readonly gain: string;
  /** What moving the computer adds on it. */
  readonly afterMove: (hostName: string) => string;
}

function moveToUseHere(hostName: string): string {
  return `Move ${hostName} to Personal to add and use them here.`;
}

/**
 * The pages a computer that has not moved has none of: a cloud
 * configuration's. Under a Local pick each says what it gives and offers the
 * one move that gives it.
 */
const LOCAL_MOVE_PAGES: ReadonlyMap<SettingsSectionId, LocalMovePageCopy> =
  new Map<SettingsSectionId, LocalMovePageCopy>([
    [
      "mcp-servers",
      {
        title: MCP_SERVERS.page.label,
        description: MCP_SERVERS.page.description,
        gain: "Add an MCP server once and every coding agent can use it, on this computer, your other computers and your sandboxes.",
        afterMove: moveToUseHere,
      },
    ],
    [
      "skills",
      {
        title: SKILLS.page.label,
        description: SKILLS.page.description,
        gain: "Add a skill once and every coding agent can use it, on this computer, your other computers and your sandboxes.",
        afterMove: moveToUseHere,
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
 * `section`'s page under the Environment pick: on a Local pick, MCP servers,
 * Skills, Sandboxes and Storage are this offer in place of their panel;
 * every other page, and every page on any other pick, is `children`.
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
  const openMoveSheet = useMoveSheetStore((state) => state.openSheet);
  // The page sits outside the frame, so it reads the picked computer's scope
  // itself: while that computer is away its status is not read again, and
  // the away notice takes the place of the offer. `unreachable` also covers
  // a computer below the minimum version, which this page has no update path
  // for, so a reachable one keeps the offer; one the HOSTS list shows offline
  // and not serving here is away whatever its version.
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
  return (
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
              onClick={() => openMoveSheet({ hostId, hostName })}
            >
              Move to Personal
            </Button>
          </>
        )}
      </div>
    </SettingsPanelShell>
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
