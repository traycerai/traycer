import type { ReactNode } from "react";
import { ChevronDown, Code, Copy } from "lucide-react";
import { toast } from "sonner";
import type { OpenPathsTarget } from "@traycer/protocol/host/editor/unary-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useEditorOpenForClient } from "@/hooks/editor/use-editor-open-mutation";
import { useEditorOpenFeedback } from "@/hooks/editor/use-editor-open-feedback";
import { useEditorAvailability } from "@/hooks/editor/use-editor-availability-query";
import { useFinderOpenAvailability } from "@/hooks/editor/use-finder-open-availability";
import { useHostPathOpenAvailability } from "@/hooks/editor/use-host-path-open-availability";
import { useOfferableEditors } from "@/hooks/editor/use-offerable-editors";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import {
  OPEN_TARGET_ICONS,
  resolveOpenMenuState,
  type DefaultOpenTarget,
  type EditorIconComponent,
  type OpenTargetEntry,
} from "@/lib/editor/editor-menu-catalog";

export interface OpenInEditorButtonProps {
  readonly openTarget: {
    readonly workspacePath: string;
    readonly hostId: string;
  } | null;
  /**
   * The panel's OWN client (its surface pin's resolved client, or the tab's),
   * never the app-wide one: `editor.openPaths` resolves the path on the host
   * the request is SENT to, and an Epic-scoped panel's `openTarget` names its
   * own surface pin, not whatever the app-wide effective host happens to be.
   * See {@link useEditorOpenForClient}.
   */
  readonly hostClient: HostClient<HostRpcRegistry> | null;
}

export function OpenInEditorButton(props: OpenInEditorButtonProps) {
  const runnerHost = useRunnerHost();
  const { openTarget } = props;
  // Editor URL schemes launch on this machine, so require a local target
  // (or a mock host). Keep hooks unconditional.
  const openTargetHostId = openTarget?.hostId ?? null;
  const openTargetHostIsLocal = useHostPathOpenAvailability(openTargetHostId);
  // Finder also requires a Mac outside the mobile app and negotiated
  // editor.openPaths major 1, minor 1 or later.
  const finderAvailable = useFinderOpenAvailability(openTargetHostId);
  const offerableEditors = useOfferableEditors(openTargetHostId);
  const defaultEditor = useSettingsStore((s) => s.defaultEditor);
  const setDefaultEditor = useSettingsStore((s) => s.setDefaultEditor);
  const mutation = useEditorOpenForClient(props.hostClient, "workspace");
  const { active: openFeedbackActive, trigger: triggerOpenFeedback } =
    useEditorOpenFeedback();
  const availability = useEditorAvailability();
  const { copy } = useClipboardCopy({
    resetMs: 2000,
    onSuccess: () => {
      toast.success("Copied folder path");
    },
    onError: () => {
      reportableErrorToast("Couldn't copy path to clipboard.", undefined, {
        title: "Could not copy folder path",
        message: null,
        code: null,
        source: "Folder",
      });
    },
  });

  if (!runnerHost.hasLocalHost) return null;

  const hostMatches = openTarget !== null && openTargetHostIsLocal;

  // Hide editors whose URL-scheme handler is not registered on the host's
  // machine (i.e. not installed) so a user is never offered one that fails to
  // launch. While the probe is in flight (`null`) show the full catalog rather
  // than flashing an empty list. The primary half opens the user's default
  // editor when available, otherwise the first available one.
  const availableEditorIds = availability.data ?? null;
  const { targets, noTargetsAvailable, primaryTargetId } = resolveOpenMenuState(
    {
      catalog: offerableEditors,
      availableEditorIds,
      finderAvailable,
      defaultTarget: defaultEditor,
    },
  );
  const PrimaryIcon: EditorIconComponent | null =
    primaryTargetId !== null ? OPEN_TARGET_ICONS[primaryTargetId] : null;
  const PrimaryButtonIcon = PrimaryIcon ?? Code;
  const openingEditor = mutation.isPending || openFeedbackActive;

  // Takes the wire target: Finder shares the whole pressed-feedback / disable
  // cycle with the editors and differs only in the literal it sends.
  const openInEditor = (editorId: OpenPathsTarget) => {
    if (!hostMatches || openingEditor) return;
    triggerOpenFeedback();
    mutation.mutate({ editorId, paths: [openTarget.workspacePath] });
  };

  const handleOpenPrimaryEditor = () => {
    if (primaryTargetId === null) return;
    openInEditor(primaryTargetId);
  };

  const handleSelectTarget = (targetId: DefaultOpenTarget) => {
    setDefaultEditor(targetId);
    openInEditor(targetId);
  };

  const handleCopyPath = () => {
    if (openTarget === null) return;
    copy(openTarget.workspacePath);
  };

  return (
    // `ButtonGroup` owns the joined corners (and the shared inner edge) so
    // neither half has to spell out a `rounded-*-none` of its own.
    <ButtonGroup
      className="shrink-0 items-center"
      data-testid="workspace-open-in-editor"
    >
      <Button
        type="button"
        variant="ghost"
        size="icon"
        disabled={openingEditor || noTargetsAvailable || !hostMatches}
        aria-label="Open folder in editor"
        data-testid="workspace-open-in-editor-primary"
        className="size-7"
        onClick={handleOpenPrimaryEditor}
      >
        <PrimaryButtonGlyph
          openingEditor={openingEditor}
          icon={<PrimaryButtonIcon className="size-3.5" aria-hidden />}
        />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={openingEditor || !hostMatches}
            aria-label="Choose editor"
            data-testid="workspace-open-in-editor-chevron"
            className="size-5"
          >
            <ChevronDown className="size-3" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-[min(90vw,11rem)]"
          data-testid="workspace-open-in-editor-menu"
        >
          <EditorChooserMenuItems
            targets={targets}
            openingEditor={openingEditor}
            onSelectTarget={handleSelectTarget}
            onCopyPath={handleCopyPath}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  );
}

/** Accept a rendered icon so the pending state works with any icon family. */
function PrimaryButtonGlyph(props: {
  readonly openingEditor: boolean;
  readonly icon: ReactNode;
}) {
  if (props.openingEditor) {
    return (
      <AgentSpinningDots
        className="size-3.5"
        testId="workspace-open-in-editor-spinner"
        variant={undefined}
      />
    );
  }
  return props.icon;
}

interface EditorChooserMenuItemsProps {
  readonly targets: ReadonlyArray<OpenTargetEntry>;
  readonly openingEditor: boolean;
  readonly onSelectTarget: (targetId: DefaultOpenTarget) => void;
  readonly onCopyPath: () => void;
}

// The launching items swap their leading icon for the spinner and keep their
// label, so a disabled item reads as work in progress. Copy path is untouched:
// it reaches no host and never disables.
function EditorChooserMenuItems(props: EditorChooserMenuItemsProps) {
  const { targets, openingEditor } = props;
  return (
    <>
      {targets.map((target) => {
        const Icon = OPEN_TARGET_ICONS[target.id];
        return (
          <DropdownMenuItem
            key={target.id}
            data-testid={`workspace-open-in-editor-${target.id}`}
            disabled={openingEditor}
            onSelect={() => props.onSelectTarget(target.id)}
          >
            {openingEditor ? (
              <AgentSpinningDots
                className="size-3.5"
                testId={`workspace-open-in-editor-${target.id}-spinner`}
                variant={undefined}
              />
            ) : (
              <Icon className="size-3.5" aria-hidden />
            )}
            <span>{target.label}</span>
          </DropdownMenuItem>
        );
      })}
      {targets.length > 0 ? <DropdownMenuSeparator /> : null}
      <DropdownMenuItem
        data-testid="workspace-open-in-editor-copy-path"
        onSelect={props.onCopyPath}
      >
        <Copy className="size-3.5" aria-hidden />
        <span>Copy path</span>
      </DropdownMenuItem>
    </>
  );
}
