import { NODE_TINT_CLASS } from "@/components/epic-canvas/use-epic-node-icon-tone";
import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  useColumnOverlayGeometry,
  useColumnOverlayPlacement,
} from "@/components/layout/column-edge-context";
import {
  EPIC_NODE_ICONS,
  DEFAULT_EPIC_NODE_NAMES,
  type EpicNodeKind,
} from "@/lib/artifacts/node-display";
import { ADDABLE_TYPES } from "@/components/epic-canvas/add-node-options";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";

export interface AddArtifactDropdownProps {
  children: ReactNode;
  panelHeader: boolean;
  open: boolean | undefined;
  onOpenChange: ((open: boolean) => void) | undefined;
  menuTestId: string;
  itemTestId: (type: EpicNodeKind) => string;
  onAdd: (type: EpicNodeKind) => void;
  disabled: boolean | undefined;
  /** Tooltip text to show when disabled. `null` when no special message needed. */
  disabledTooltip: string | null;
  disabledTypes: ReadonlyArray<EpicNodeKind> | undefined;
  /**
   * Optional set of kinds to omit from the dropdown.
   */
  excludeTypes: ReadonlyArray<EpicNodeKind> | undefined;
  /** Runs as the menu closes, just before focus returns to the trigger. */
  onCloseAutoFocus: ((event: Event) => void) | undefined;
}

function panelMenuPosition(
  enabled: boolean,
  geometry: {
    readonly side: "left" | "right" | "bottom";
    readonly offset: number;
  },
  placement: { readonly align: "start" | "end" } | null,
): {
  readonly side: "left" | "right" | "bottom";
  readonly sideOffset: number;
  readonly align: "start" | "end";
} {
  if (!enabled) return { side: "bottom", sideOffset: 4, align: "end" };
  return {
    side: geometry.side,
    sideOffset: geometry.offset,
    align: geometry.side === "bottom" ? "end" : (placement?.align ?? "start"),
  };
}

/**
 * Shared dropdown that lists all addable artifact types. Used by the
 * sidebar header "+", per-row inline "+", and other add-node entry points.
 */
export function AddNodeDropdown(props: AddArtifactDropdownProps) {
  const {
    children,
    open,
    onOpenChange,
    menuTestId,
    itemTestId,
    onAdd,
    disabled,
    disabledTooltip,
    disabledTypes,
    excludeTypes,
    onCloseAutoFocus,
  } = props;
  const [observedOpen, setObservedOpen] = useState(false);
  const triggerRef = useRef<HTMLSpanElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const mobile = useIsMobileViewport();
  const placement = useColumnOverlayPlacement("top");
  const panelPlacement = props.panelHeader && !mobile;
  const geometry = useColumnOverlayGeometry({
    trigger: triggerRef,
    content: contentRef,
    preferred: panelPlacement ? placement?.side : undefined,
    open: open ?? observedOpen,
    minimumWidthRem: 11,
  });
  const position = panelMenuPosition(panelPlacement, geometry, placement);
  const visibleTypes =
    excludeTypes === undefined || excludeTypes.length === 0
      ? ADDABLE_TYPES
      : ADDABLE_TYPES.filter((type) => !excludeTypes.includes(type));
  const artifactIconColors = useSettingsStore(
    (state) => state.artifactIconColors,
  );
  const artifactIconColorMode = useSettingsStore(
    (state) => state.artifactIconColorMode,
  );

  // When disabled there is no dropdown, so the tooltip (e.g. "Reconnect to
  // make changes.") can wrap the trigger directly. In the interactive path the
  // trigger must be the *direct* child of `DropdownMenuTrigger asChild`: that
  // slot clones the child to inject the open-menu handlers and ref, and
  // `TooltipWrapper` does not forward them, so interposing it would swallow the
  // click and the menu would never open.
  if (disabled) {
    return (
      <TooltipWrapper
        label={disabledTooltip}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        {children}
      </TooltipWrapper>
    );
  }

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setObservedOpen(next);
        onOpenChange?.(next);
      }}
    >
      <span ref={triggerRef} className="inline-flex">
        <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      </span>
      <DropdownMenuContent
        ref={contentRef}
        {...position}
        className="w-[min(90vw,11rem)]"
        data-testid={menuTestId}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {visibleTypes.map((type) => {
          const itemDisabled = disabledTypes?.includes(type) ?? false;
          const OptionIcon = EPIC_NODE_ICONS[type];
          const iconColor = artifactIconColors[type];
          const iconStyle =
            artifactIconColorMode === "byType"
              ? ({ "--swatch": iconColor } as CSSProperties)
              : undefined;
          return (
            <DropdownMenuItem
              key={type}
              data-testid={itemTestId(type)}
              onSelect={() => {
                onAdd(type);
              }}
              disabled={itemDisabled}
            >
              <OptionIcon
                className={cn(
                  "size-3.5",
                  artifactIconColorMode === "byType" && NODE_TINT_CLASS,
                  artifactIconColorMode === "none" && "text-muted-foreground",
                )}
                style={iconStyle}
              />
              {DEFAULT_EPIC_NODE_NAMES[type]}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
