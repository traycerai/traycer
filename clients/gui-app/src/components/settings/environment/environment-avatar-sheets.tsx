/**
 * Docs: see ../SETTINGS.md (Agents → Avatar sheets).
 * Update that file whenever this settings surface changes.
 */
import { useMemo, useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  spriteSheetGridOf,
  type EnvironmentSpriteSheet,
} from "@traycer/protocol/host/environment/sprite-sheets";
import {
  useEnvironmentSpriteSheet,
  useTaskSpriteSheetSource,
} from "@/components/task-bots/use-task-sprite-sheet-source";
import { usePersonalHostScope } from "@/components/settings/host-scope/use-host-scope";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { CreateAvatarSheet } from "@/components/task-bots/create-avatar-sheet";
import { TeamReadFailed } from "./team-read-failed";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  SPRITE_SHEETS_LIST_METHOD,
  useSpriteSheetsListQuery,
} from "@/hooks/environment/use-sprite-sheet-queries";
import { useSpriteSheetReadHosts } from "@/hooks/environment/use-sprite-sheet-read-hosts";
import {
  SPRITE_SHEETS_REMOVE_METHOD,
  useSpriteSheetRemove,
} from "@/hooks/environment/use-sprite-sheet-remove-mutation";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { HostRpcRegistry } from "@/lib/host";
import { AvatarSheetIcon } from "@/components/task-bots/avatar-sheet-icon";
import {
  useCanEditConfiguration,
  useConfigurationSource,
} from "./configuration-source";

/** How many of a sheet's icons its row shows. */
const PREVIEW_CELLS = 6;

function sheetTitle(fileName: string): string {
  return spriteSheetGridOf(fileName)?.title ?? fileName;
}

/**
 * The environment's avatar sheets, each with Remove for a person who may
 * change the environment. Sheets are added from a task, never here. Absent
 * on a Local pick, and while the computer this page reads through does not
 * list the environment's sheets.
 */
export function EnvironmentAvatarSheets(): ReactNode {
  const source = useConfigurationSource();
  const environmentId = source.kind === "pool" ? source.environmentId : null;

  // The computer this page is showing for the team; with none picked, the
  // one a task's sheet menus ask when no task's session names one.
  const viewing = useTeamViewingHost();
  const fallback = useTaskSpriteSheetSource(null);
  const client = viewing.client ?? fallback.client;
  return environmentId === null ? null : (
    <AvatarSheets client={client} environmentId={environmentId} />
  );
}

export function PersonalAvatarSheets(): ReactNode {
  const scope = usePersonalHostScope();
  const list = useEnvironmentListQuery("personal");
  const personal = list.data?.environments.find(
    (row) => row.ownerKind === "user",
  );
  if (list.isError) {
    return <AvatarSheetsError onRetry={() => void list.refetch()} />;
  }
  if (!personal) return null;
  return (
    <AvatarSheets
      key={personal.environmentId}
      client={scope.client}
      environmentId={personal.environmentId}
    />
  );
}

function AvatarSheetsSection({
  action,
  children,
}: {
  readonly action: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <section
      aria-labelledby="environment-avatar-sheets-heading"
      className="flex max-h-2/5 shrink-0 flex-col gap-3 overflow-y-auto border-t border-border/60 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="environment-avatar-sheets-heading"
          className="text-ui-md font-semibold text-foreground"
        >
          Avatar sheets
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function AvatarSheetsError({
  onRetry,
}: {
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <AvatarSheetsSection action={null}>
      <TeamReadFailed
        message="Couldn’t load avatar sheets."
        onRetry={onRetry}
      />
    </AvatarSheetsSection>
  );
}

function AvatarSheets({
  client,
  environmentId,
}: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly environmentId: string;
}): ReactNode {
  const canEdit = useCanEditConfiguration();
  const { hostId } = useReactiveHostReadiness(client);
  const listed = useHostSupportsMethod(hostId, {
    method: SPRITE_SHEETS_LIST_METHOD,
    environmentId,
  });
  const removable = useHostSupportsMethod(hostId, {
    method: SPRITE_SHEETS_REMOVE_METHOD,
    environmentId,
  });
  const list = useSpriteSheetsListQuery(client, environmentId, listed, false);
  const otherHosts = useSpriteSheetReadHosts(null, environmentId);
  // Previews ask the computer the list came from first: it may be the only
  // one that holds this team's sheets.
  const readHosts = useMemo(
    () =>
      client === null
        ? otherHosts
        : [client, ...otherHosts.filter((other) => other !== client)],
    [client, otherHosts],
  );
  const remove = useSpriteSheetRemove(client);
  const [removing, setRemoving] = useState<string | null>(null);
  const sheets = list.data?.outcome === "listed" ? list.data.sheets : null;
  const mayRemove = canEdit && removable;
  // A confirmation left open by someone who may no longer remove, or whose
  // list is gone, is withdrawn: it cannot come back with either.
  if (removing !== null && (!mayRemove || sheets === null)) setRemoving(null);
  if (sheets === null) {
    return listed && list.isError ? (
      <AvatarSheetsError onRetry={() => void list.refetch()} />
    ) : null;
  }
  return (
    <AvatarSheetsSection
      action={
        canEdit && hostId !== null ? (
          <CreateAvatarSheet hostId={hostId} onStarted={null} />
        ) : null
      }
    >
      {sheets.length === 0 ? (
        <p className="text-ui-sm text-muted-foreground">
          {canEdit
            ? "Start a new task with a prompt you can edit. Add the sheet from the preview, then choose an icon in Edit bot."
            : "No avatar sheets yet."}
        </p>
      ) : (
        <ul
          aria-label="Avatar sheets"
          className="divide-y divide-border/60 rounded-lg border border-border/60"
        >
          {sheets.map((sheet) => (
            <AvatarSheetRow
              key={sheet.fileName}
              environmentId={environmentId}
              sheet={sheet}
              readHosts={readHosts}
              onRemove={mayRemove ? () => setRemoving(sheet.fileName) : null}
              busy={remove.isPending}
            />
          ))}
        </ul>
      )}
      <ConfirmDestructiveDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={removing === null ? "" : `Remove "${sheetTitle(removing)}"?`}
        description="Bots using this sheet go back to the default icon, and it stops being the sheet for new bots where it was chosen."
        cascadeSummary={null}
        actionLabel="Remove"
        isPending={remove.isPending}
        blockedReason={null}
        onConfirm={() => {
          if (removing === null) return;
          remove.mutate(
            { environmentId, fileName: removing },
            { onSettled: () => setRemoving(null) },
          );
        }}
      />
    </AvatarSheetsSection>
  );
}

function AvatarSheetRow(props: {
  readonly environmentId: string;
  readonly sheet: EnvironmentSpriteSheet;
  readonly readHosts: readonly HostClient<HostRpcRegistry>[];
  /** `null` for a person who cannot remove the sheet. */
  readonly onRemove: (() => void) | null;
  readonly busy: boolean;
}): ReactNode {
  const { sheet } = props;
  const title = sheetTitle(sheet.fileName);
  const image = useEnvironmentSpriteSheet(
    props.environmentId,
    sheet.fileName,
    props.readHosts,
  );
  const cells = Array.from(
    { length: Math.min(PREVIEW_CELLS, sheet.columns * sheet.rows) },
    (_, cell) => cell,
  );
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-3 p-3">
      <span className="min-w-0 flex-1 truncate text-ui-sm">{title}</span>
      {image === null ? null : (
        <span
          aria-hidden="true"
          data-testid={`avatar-sheet-preview-${sheet.fileName}`}
          className="flex shrink-0 items-center gap-1"
        >
          {cells.map((cell) => (
            <AvatarSheetIcon key={cell} cell={cell} image={image} />
          ))}
        </span>
      )}
      {props.onRemove === null ? null : (
        <Button
          type="button"
          variant="destructive-ghost"
          size="sm"
          disabled={props.busy}
          aria-label={`Remove ${title}`}
          onClick={props.onRemove}
        >
          Remove
        </Button>
      )}
    </li>
  );
}
