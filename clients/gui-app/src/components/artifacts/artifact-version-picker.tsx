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
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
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
  const { selectedVersion, history } = version;
  if (versionChoice(version) === "none") return null;
  // Read while the menu is closed: a query result re-renders its owner only
  // for the fields read, and the menu's items mount only when it opens, so a
  // list that fails first would otherwise stay "Loading versions…".
  const status: HistoryStatus = {
    pending: history.isPending,
    failed: history.isError,
    paging: history.isPlaceholderData,
  };
  const label = shownVersionLabel(version);
  return (
    <DropdownMenu onOpenChange={(open) => readListAgain(version, open)}>
      <DropdownMenuTrigger asChild>
        <Button
          variant={
            selectedVersion === null || version.undecided
              ? "ghost"
              : "warning-ghost"
          }
          size={coarsePointer ? "touch" : "sm"}
          aria-label={`${kind.historyName}: ${label}`}
          disabled={versionChoice(version) === "disabled"}
        >
          <History />
          <span>{label}</span>
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-max">
        <DropdownMenuLabel>Version history</DropdownMenuLabel>
        <ArtifactVersionChoices version={version} kind={kind} />
        <ArtifactHistoryPages version={version} status={status} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The same list as a row of a menu, opening beside it. */
export function ArtifactVersionMenuItem<
  Selection,
  Page extends ArtifactVersionPage<Selection & ListedArtifactVersion>,
>({
  version,
  kind,
}: {
  readonly version: ArtifactVersionState<Selection, Page>;
  readonly kind: ArtifactVersionKind<Selection>;
}) {
  const { history } = version;
  if (versionChoice(version) === "none") return null;
  const status: HistoryStatus = {
    pending: history.isPending,
    failed: history.isError,
    paging: history.isPlaceholderData,
  };
  return (
    <DropdownMenuSub onOpenChange={(open) => readListAgain(version, open)}>
      <DropdownMenuSubTrigger disabled={versionChoice(version) === "disabled"}>
        <History />
        Version
        <DropdownMenuShortcut>
          {shownVersionLabel(version)}
        </DropdownMenuShortcut>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <ArtifactVersionChoices version={version} kind={kind} />
        <ArtifactHistoryPages version={version} status={status} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

type AnyVersionState = Pick<
  ArtifactVersionState<unknown, ArtifactVersionPage<ListedArtifactVersion>>,
  | "selectionAvailable"
  | "availability"
  | "selectedVersion"
  | "selectedVersionNumber"
  | "currentVersionNumber"
  | "undecided"
>;

/**
 * On Traycer cloud the history cannot be read, so the control is shown but
 * not pressable. A pinned earlier version keeps the menu, the reader's one
 * way back to Latest.
 */
function versionChoice(
  version: AnyVersionState,
): "none" | "disabled" | "available" {
  if (!version.selectionAvailable) return "none";
  if (version.selectedVersion !== null || version.availability === "available")
    return "available";
  return version.availability === "hidden" ? "none" : "disabled";
}

/** A capture not compared with the current version yet may be that version. */
function unnumberedLabel({ undecided }: { readonly undecided: boolean }) {
  return undecided ? "Saved version" : "Older version";
}

/**
 * Kept short: the list names every version with its number and time. An older
 * version is tinted in the bar, since reading a stale version without
 * noticing is what the label is there to prevent.
 */
function shownVersionLabel(version: AnyVersionState): string {
  const { selectedVersionNumber, currentVersionNumber } = version;
  if (version.selectedVersion === null) return "Latest";
  if (version.undecided || selectedVersionNumber === null)
    return unnumberedLabel(version);
  return currentVersionNumber === null
    ? `v${selectedVersionNumber}`
    : `v${selectedVersionNumber} of ${currentVersionNumber}`;
}

/**
 * The list is read again on every open, over the rows already shown: a version
 * lands on the history after the file or page it records changes, so the
 * answer cached for that content can be missing it.
 */
function readListAgain(
  version: {
    readonly history: {
      readonly isEnabled: boolean;
      readonly refetch: (options: { cancelRefetch: boolean }) => unknown;
    };
  },
  open: boolean,
): void {
  if (open && version.history.isEnabled)
    void version.history.refetch({ cancelRefetch: false });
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
          unnumbered="Latest"
          capturedAt={
            currentCapture === undefined
              ? null
              : kind.capturedAt(currentCapture)
          }
          shownInChat={currentCapture?.shownInChat === true}
          latest
        />
      </DropdownMenuRadioItem>
      {/* A kept selection does not say whether it was shown in a chat. */}
      {selectedId === "selected" && selectedVersion !== null ? (
        <DropdownMenuRadioItem value="selected">
          <ArtifactVersionLabel
            versionNumber={selectedVersionNumber}
            unnumbered={unnumberedLabel(version)}
            capturedAt={kind.capturedAt(selectedVersion)}
            shownInChat={false}
            latest={false}
          />
        </DropdownMenuRadioItem>
      ) : null}
      {versions
        .filter((item) => item.versionNumber !== currentVersionNumber)
        .map((item) => (
          <DropdownMenuRadioItem key={item.id} value={item.id}>
            <ArtifactVersionLabel
              versionNumber={item.versionNumber}
              unnumbered={unnumberedLabel(version)}
              capturedAt={kind.capturedAt(item)}
              shownInChat={item.shownInChat === true}
              latest={false}
            />
          </DropdownMenuRadioItem>
        ))}
    </DropdownMenuRadioGroup>
  );
}

function ArtifactVersionLabel(props: {
  readonly versionNumber: number | null;
  /** What it is called without a number. */
  readonly unnumbered: string;
  readonly capturedAt: number | null;
  readonly shownInChat: boolean;
  readonly latest: boolean;
}) {
  const label =
    props.versionNumber === null
      ? props.unnumbered
      : `Version ${props.versionNumber}${props.latest ? " · Latest" : ""}`;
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
          {props.shownInChat ? " · Shown in chat" : null}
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
