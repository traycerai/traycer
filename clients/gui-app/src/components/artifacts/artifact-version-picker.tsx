import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { ChevronDown, History } from "lucide-react";
import type {
  ArtifactVersionPage,
  ArtifactVersionState,
  ListedArtifactVersion,
} from "@/hooks/epic/artifact-version-state";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** How the picker reads one kind's versions. */
export interface ArtifactVersionKind<Selection> {
  /** The button's accessible name, ahead of the version on show. */
  readonly historyName: string;
  /** Equal for a kept selection and the listed version it names. */
  readonly identity: (version: Selection) => string;
  readonly capturedAt: (version: Selection) => number;
}

export function ArtifactVersionPicker<
  Selection,
  Page extends ArtifactVersionPage<Selection & ListedArtifactVersion>,
>({
  version,
  kind,
}: {
  readonly version: ArtifactVersionState<Selection, Page>;
  readonly kind: ArtifactVersionKind<Selection>;
}) {
  const coarsePointer = useCoarsePointer();
  const {
    selectedVersion,
    selectedVersionNumber,
    currentVersionNumber,
    history,
  } = version;
  if (!version.selectionAvailable) return null;
  if (version.availability === "hidden" && selectedVersion === null) {
    return null;
  }
  // On Traycer cloud the history cannot be read, so the control is shown but
  // not pressable. A pinned earlier version keeps the menu, the reader's one
  // way back to Latest.
  const disabled =
    version.availability === "disabled" && selectedVersion === null;
  // Read while the menu is closed: a query result re-renders its owner only
  // for the fields read, and the menu's items mount only when it opens, so a
  // list that fails first would otherwise stay "Loading versions…".
  const status: HistoryStatus = {
    pending: history.isPending,
    failed: history.isError,
    paging: history.isPlaceholderData,
  };
  // The button stays short: the menu names every version with its number and
  // time. An older version is tinted, since reading a stale version without
  // noticing is what the label is there to prevent.
  let label = "Latest";
  if (selectedVersion !== null) {
    if (selectedVersionNumber === null) label = "Saved version";
    else if (currentVersionNumber === null) label = `v${selectedVersionNumber}`;
    else label = `v${selectedVersionNumber} of ${currentVersionNumber}`;
  }
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        // The list is read again on every open, over the rows already shown:
        // a version lands on the history after the file or page it records
        // changes, so the answer cached for that content can be missing it.
        if (open && history.isEnabled)
          void history.refetch({ cancelRefetch: false });
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          data-pane-navigation=""
          variant={selectedVersion === null ? "ghost" : "warning-ghost"}
          size={coarsePointer ? "touch" : "sm"}
          aria-label={`${kind.historyName}: ${label}`}
          disabled={disabled}
        >
          <History />
          <span>{label}</span>
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        data-pane-navigation=""
        align="end"
        className="min-w-max"
      >
        <DropdownMenuLabel>Version history</DropdownMenuLabel>
        <ArtifactVersionChoices version={version} kind={kind} />
        <ArtifactHistoryPages version={version} status={status} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ArtifactVersionChoices<
  Selection,
  Page extends ArtifactVersionPage<Selection & ListedArtifactVersion>,
>({
  version,
  kind,
}: {
  readonly version: ArtifactVersionState<Selection, Page>;
  readonly kind: ArtifactVersionKind<Selection>;
}) {
  const {
    selectedVersion,
    selectedVersionNumber,
    currentVersionNumber,
    history,
  } = version;
  const selectedIdentity =
    selectedVersion === null ? null : kind.identity(selectedVersion);
  const versions = history.data?.versions ?? [];
  const selectedId =
    selectedVersion === null
      ? "latest"
      : (versions.find((item) => kind.identity(item) === selectedIdentity)
          ?.id ?? "selected");
  const currentCapture = versions.find(
    (item) => item.versionNumber === currentVersionNumber,
  );
  return (
    <DropdownMenuRadioGroup
      value={selectedId}
      onValueChange={(id) => {
        if (id === "latest") version.selectVersion(null);
        else {
          const next = versions.find((item) => item.id === id);
          if (next !== undefined) version.selectVersion(next);
        }
      }}
    >
      <DropdownMenuRadioItem value="latest">
        <ArtifactVersionLabel
          versionNumber={currentVersionNumber}
          capturedAt={
            currentCapture === undefined
              ? null
              : kind.capturedAt(currentCapture)
          }
          latest
        />
      </DropdownMenuRadioItem>
      {selectedId === "selected" && selectedVersion !== null ? (
        <DropdownMenuRadioItem value="selected">
          <ArtifactVersionLabel
            versionNumber={selectedVersionNumber}
            capturedAt={kind.capturedAt(selectedVersion)}
            latest={false}
          />
        </DropdownMenuRadioItem>
      ) : null}
      {/* The current version is the Latest row above, never a row of its own. */}
      {versions
        .filter((item) => item.versionNumber !== currentVersionNumber)
        .map((item) => (
          <DropdownMenuRadioItem key={item.id} value={item.id}>
            <ArtifactVersionLabel
              versionNumber={item.versionNumber}
              capturedAt={kind.capturedAt(item)}
              latest={false}
            />
          </DropdownMenuRadioItem>
        ))}
    </DropdownMenuRadioGroup>
  );
}

function ArtifactVersionLabel(props: {
  readonly versionNumber: number | null;
  readonly capturedAt: number | null;
  readonly latest: boolean;
}) {
  let label = props.latest ? "Latest" : "Saved version";
  if (props.versionNumber !== null) {
    label = `Version ${props.versionNumber}${props.latest ? " · Latest" : ""}`;
  }
  return (
    <span className="flex flex-col items-start">
      <span>{label}</span>
      {props.capturedAt === null ? null : (
        <span className="text-ui-xs text-muted-foreground">
          {new Date(props.capturedAt).toLocaleString(undefined, {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          })}
        </span>
      )}
    </span>
  );
}

interface HistoryStatus {
  readonly pending: boolean;
  readonly failed: boolean;
  /** Another page is loading while the shown one stays. */
  readonly paging: boolean;
}

function ArtifactHistoryPages<
  Selection,
  Page extends ArtifactVersionPage<Selection & ListedArtifactVersion>,
>({
  version,
  status,
}: {
  readonly version: ArtifactVersionState<Selection, Page>;
  readonly status: HistoryStatus;
}) {
  const { history } = version;
  const nextCursor = history.data?.nextCursor;
  const hasOlder = nextCursor !== undefined && nextCursor !== null;
  return (
    <>
      {status.pending && version.availability === "available" ? (
        <DropdownMenuItem disabled>Loading versions…</DropdownMenuItem>
      ) : null}
      {status.failed ? (
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault();
            void history.refetch();
          }}
        >
          Couldn't load versions. Retry
        </DropdownMenuItem>
      ) : null}
      {version.hasNewer || hasOlder ? <DropdownMenuSeparator /> : null}
      {version.hasNewer ? (
        <DropdownMenuItem
          disabled={status.paging}
          onSelect={(event) => {
            event.preventDefault();
            version.showNewest();
          }}
        >
          Newest versions
        </DropdownMenuItem>
      ) : null}
      {hasOlder ? (
        <DropdownMenuItem
          disabled={status.paging}
          onSelect={(event) => {
            event.preventDefault();
            version.showOlder();
          }}
        >
          Older versions
        </DropdownMenuItem>
      ) : null}
    </>
  );
}
