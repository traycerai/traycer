import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  Bug,
  Cookie,
  EllipsisVertical,
  ExternalLink,
  Info,
  Minus,
  Search,
  MonitorSmartphone,
  PictureInPicture2,
  Plus,
  RotateCcw,
  RotateCw,
  SquareMousePointer,
  VenetianMask,
  X,
  ZoomIn,
} from "lucide-react";
import type { TileController } from "@/components/epic-canvas/renderers/tile-controller";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import type { BrowserAnnotationSessionController } from "@/hooks/browser/use-browser-annotation-session";
import { Button } from "@/components/ui/button";
import { FocusKeepingButton } from "@/components/browser-tile/focus-keeping-button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useOpenLink } from "@/lib/links/open-link";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { registrableDomainForUrl } from "@traycer/protocol/host/browser/registrable-domain";

const BROWSER_PRIVATE_SESSION_SHIELD_COPY = {
  headline: "Private session",
  detail:
    "This session has its own throwaway jar. It starts signed out, shares no cookies with your other tabs, and everything in it is discarded when the session closes.",
} as const;

export interface BrowserPictureInPictureControl {
  readonly disabled: boolean;
  readonly convert: () => void;
}

function hasBrowserMoreMenu({ capabilities }: TileController): boolean {
  return capabilities.zoom || capabilities.devtools || capabilities.siteInfo;
}

export function BrowserTileToolbar({
  controller,
  pictureInPicture,
  loading,
  rowRef,
  addressFolded,
}: {
  readonly addressFolded?: boolean;
  readonly rowRef?: RefObject<HTMLDivElement | null>;
  readonly controller: TileController;
  readonly pictureInPicture: BrowserPictureInPictureControl | null;
  readonly loading: boolean;
}) {
  const capabilities = controller.capabilities;
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const navigation = useRef<HTMLDivElement>(null);
  const external = useRef<HTMLDivElement>(null);
  const showNav =
    capabilities.back || capabilities.forward || capabilities.reload;
  const showAddress = capabilities.navigate;
  const showTrailing =
    controller.viewport !== null ||
    capabilities.annotate ||
    pictureInPicture !== null ||
    controller.profile === "isolated" ||
    hasBrowserMoreMenu(controller);
  if (!showNav && !showAddress && !showTrailing) return null;

  return (
    <div
      ref={rowRef}
      data-browser-toolbar-row
      className="flex min-h-0 min-w-0 items-center gap-2 border-b border-border px-2 py-1.5 text-ui-sm pointer-coarse:touch-chrome @max-[12rem]/native-tools:gap-1 @max-[12rem]/native-tools:px-1"
    >
      {showNav ? (
        <div
          ref={navigation}
          className="contents @max-[16rem]/native-tools:hidden"
        >
          <BrowserTileToolbarNav controller={controller} loading={loading} />
        </div>
      ) : null}
      {showAddress ? (
        <BrowserTileToolbarAddress
          foldedTrigger={addressFolded ? moreTrigger : null}
          controller={controller}
          external={external}
        />
      ) : null}
      <div className="contents @max-[29rem]/native-tools:hidden">
        <BrowserTileComputerName name={controller.computerName} />
      </div>
      {showTrailing ? (
        <BrowserTileToolbarTrailing
          rowRef={rowRef}
          addressFolded={addressFolded === true}
          moreTrigger={moreTrigger}
          controller={controller}
          external={external}
          navigation={navigation}
          loading={loading}
          pictureInPicture={pictureInPicture}
        />
      ) : null}
    </div>
  );
}

/**
 * The touch-grade chrome: the same nav buttons, the address field, and the
 * page-loading spinner. No PiP and no more-menu - a coarse pointer has no
 * hover to reveal them and the tile has no room.
 */
export function BrowserTileToolbarCompact(props: {
  readonly controller: TileController;
  readonly loading: boolean;
  /** "Open on this phone", where the page and the device allow it. */
  readonly openOnPhone: ReactNode;
}) {
  const url = props.controller.url;
  return (
    <div
      className="flex min-h-11 w-full shrink-0 items-center gap-1 border-b border-border px-2 pointer-coarse:touch-chrome"
      data-testid="browser-tile-toolbar-compact"
    >
      <BrowserTileToolbarNav
        controller={props.controller}
        loading={props.loading}
      />
      {props.controller.capabilities.navigate ? (
        <BrowserTileToolbarAddress
          foldedTrigger={null}
          controller={props.controller}
          external={null}
        />
      ) : (
        <div className="min-w-0 flex-1 truncate px-1 text-ui-sm text-muted-foreground select-text">
          {url === "" ? "New tab" : url}
        </div>
      )}
      <BrowserTileComputerName name={props.controller.computerName} />
      <BrowserResponsiveToggle controller={props.controller} />
      {props.openOnPhone}
      {props.loading && !props.controller.capabilities.reload ? (
        <span role="status" aria-label="Page loading" className="shrink-0">
          <AgentSpinningDots
            className={undefined}
            testId="browser-tile-toolbar-compact-loading"
            variant={undefined}
            tone="muted"
          />
        </span>
      ) : null}
    </div>
  );
}

export function BrowserTileComputerName(props: {
  readonly name: string | null;
}) {
  if (props.name === null) return null;
  return (
    <TooltipWrapper label={props.name} side="top" sideOffset={6} align="center">
      {/* A real button, not `tabIndex` on a span
          (jsx-a11y/no-noninteractive-tabindex), so a keyboard can reach the
          full name of a truncated computer. No `onClick`: focus is its job. */}
      <button
        type="button"
        data-testid="browser-tile-computer-name"
        aria-label={props.name}
        className="min-w-0 max-w-[30%] shrink cursor-default truncate rounded-sm bg-transparent text-left text-ui-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        {props.name}
      </button>
    </TooltipWrapper>
  );
}

function BrowserTileToolbarNav(props: {
  readonly controller: TileController;
  readonly loading: boolean;
}) {
  const controller = props.controller;
  const capabilities = controller.capabilities;
  return (
    <div className="flex shrink-0 items-center gap-1">
      {capabilities.back ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Back"
          disabled={controller.disabled || !controller.canGoBack}
          onClick={controller.onBack}
        >
          <ArrowLeft />
        </Button>
      ) : null}
      {capabilities.forward ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Forward"
          disabled={controller.disabled || !controller.canGoForward}
          onClick={controller.onForward}
        >
          <ArrowRight />
        </Button>
      ) : null}
      <BrowserTileReloadOrStop
        controller={controller}
        loading={props.loading}
      />
    </div>
  );
}

/**
 * The browser shape: while a navigation is in flight, Reload becomes Stop
 * and the spinner sits beside it, so a slow page can be cancelled the way
 * every browser allows. A runtime with no stop on its wire (screencast)
 * keeps the spinner inside Reload, which is what it always did.
 */
function BrowserTileReloadOrStop(props: {
  readonly controller: TileController;
  readonly loading: boolean;
}) {
  const controller = props.controller;
  const capabilities = controller.capabilities;
  if (!capabilities.reload) return null;
  if (props.loading && capabilities.stop) {
    return (
      <>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Stop"
          disabled={controller.disabled}
          onClick={controller.onStop}
        >
          <X />
        </Button>
        <span role="status" aria-label="Page loading" className="shrink-0">
          <AgentSpinningDots
            className={undefined}
            testId="browser-reload-loading"
            variant={undefined}
            tone="muted"
          />
        </span>
      </>
    );
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label="Reload"
      aria-busy={props.loading}
      disabled={controller.disabled}
      onClick={controller.onReload}
    >
      {props.loading ? (
        <AgentSpinningDots
          className={undefined}
          testId="browser-reload-loading"
          variant={undefined}
          tone="muted"
        />
      ) : (
        <RotateCw />
      )}
    </Button>
  );
}

function BrowserTileToolbarAddress({
  controller,
  foldedTrigger,
  external,
}: {
  readonly foldedTrigger: RefObject<HTMLButtonElement | null> | null;
  readonly external: RefObject<HTMLDivElement | null> | null;
  readonly controller: TileController;
}) {
  const {
    disabled,
    setAddressInput,
    addressValue,
    url,
    onNavigate,
    onAddressChange,
    onAddressFocusChange,
    onAddressRevert,
  } = controller;
  const canOpenExternally = useCanOpenExternally(url);
  const folded = foldedTrigger !== null;
  const form = useRef<HTMLFormElement>(null);
  // Changing width must not remount the editor or move its caret.
  useLayoutEffect(() => {
    const node = form.current;
    if (folded && node?.matches(":focus-within")) node.showPopover();
  }, [folded]);
  return (
    <form
      ref={form}
      popover={folded ? "manual" : undefined}
      onFocus={
        folded ? (event) => event.currentTarget.showPopover() : undefined
      }
      onBlur={folded ? (event) => event.currentTarget.hidePopover() : undefined}
      data-browser-address-form
      className="flex min-w-0 flex-1 items-center @min-[29rem]/native-tools:basis-1/3"
      onSubmit={onNavigate}
    >
      <InputGroup className="group/address h-7 border-transparent bg-transparent shadow-none transition-[background-color,border-color,box-shadow] hover:border-input hover:bg-input/20 focus-within:bg-input/20 motion-reduce:transition-none dark:bg-transparent md:border-foreground/20 md:bg-input/15 md:dark:bg-input/15">
        <InputGroupInput
          ref={setAddressInput}
          // The rest of the toolbar already honours `disabled`; the address
          // field is where a peek tile with no host client, or any other
          // clientless tile, would otherwise submit a nav frame nothing can
          // carry.
          disabled={disabled}
          aria-label="Browser address"
          placeholder="Search or enter a website address"
          value={addressValue}
          onChange={(event) => {
            onAddressChange(event.target.value);
          }}
          onMouseDown={(event) => {
            if (
              controller.selectAddressOnFocus &&
              event.button === 0 &&
              event.currentTarget.ownerDocument.activeElement !==
                event.currentTarget
            ) {
              event.preventDefault();
              event.currentTarget.focus();
            }
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
            if (onAddressRevert === null && !folded) return;
            event.preventDefault();
            event.stopPropagation();
            if (onAddressRevert !== null) onAddressRevert();
            else foldedTrigger?.current?.focus();
          }}
          onFocus={() => onAddressFocusChange(true)}
          onBlur={() => onAddressFocusChange(false)}
          font="mono"
          className="h-full truncate px-2"
          spellCheck={false}
        />
        {canOpenExternally ? (
          <InputGroupAddon
            ref={external}
            align="inline-end"
            className="@max-[12rem]/native-tools:hidden"
          >
            <BrowserOpenExternalButton url={url} inMenu={false} />
          </InputGroupAddon>
        ) : null}
      </InputGroup>
    </form>
  );
}

function useCanOpenExternally(url: string): boolean {
  return useRunnerHostOrNull() !== null && isWebOriginUrl(url);
}

function BrowserOpenExternalButton(props: {
  readonly url: string;
  readonly inMenu: boolean;
}) {
  const openLink = useOpenLink();
  const open = (): void => {
    void openLink(props.url, "app", null);
  };
  if (props.inMenu)
    return (
      <DropdownMenuItem onSelect={open}>
        <ExternalLink aria-hidden />
        Open in default browser
      </DropdownMenuItem>
    );
  return (
    <TooltipWrapper
      label="Open in default browser"
      side="top"
      sideOffset={6}
      align="center"
    >
      <InputGroupButton
        type="button"
        size="icon-xs"
        aria-label="Open in default browser"
        variant="muted"
        className="pointer-events-none opacity-0 transition-[color,opacity] duration-150 group-hover/address:pointer-events-auto group-hover/address:opacity-100 group-focus-within/address:pointer-events-auto group-focus-within/address:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 md:pointer-events-auto md:opacity-100 motion-reduce:transition-none"
        onClick={open}
      >
        <ExternalLink aria-hidden />
      </InputGroupButton>
    </TooltipWrapper>
  );
}

function BrowserTileToolbarTrailing(props: {
  readonly moreTrigger: RefObject<HTMLButtonElement | null>;
  readonly addressFolded: boolean;
  readonly rowRef: RefObject<HTMLDivElement | null> | undefined;
  readonly navigation: RefObject<HTMLDivElement | null>;
  readonly external: RefObject<HTMLDivElement | null>;
  readonly loading: boolean;
  readonly controller: TileController;
  readonly pictureInPicture: BrowserPictureInPictureControl | null;
}) {
  const controller = props.controller;
  const capabilities = controller.capabilities;
  // The confirm dialog lives here, not inside the menu: selecting the item
  // closes the dropdown, which would unmount a dialog rendered under it before
  // it could ever open.
  const [clearSiteConfirmOpen, setClearSiteConfirmOpen] = useState(false);
  const clearSite = browserClearSiteAction(controller);
  const responsive = useRef<HTMLDivElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  return (
    <div className="flex shrink-0 items-center gap-1 border-l border-border pl-2 @max-[12rem]/native-tools:border-l-0 @max-[12rem]/native-tools:pl-0">
      <div
        ref={responsive}
        className="contents @max-[19rem]/native-tools:hidden"
      >
        <BrowserResponsiveToggle controller={controller} />
      </div>
      <div ref={tools} className="contents @max-[29rem]/native-tools:hidden">
        {controller.profile === "isolated" ? (
          <BrowserPrivateSessionShield />
        ) : null}
        {capabilities.annotate && controller.annotation !== null ? (
          <BrowserAnnotateToggle controller={controller.annotation} />
        ) : null}
        {props.pictureInPicture === null ? null : (
          <BrowserPictureInPictureButton control={props.pictureInPicture} />
        )}
      </div>
      {hasBrowserMoreMenu(controller) ? (
        <BrowserMoreMenu
          rowRef={props.rowRef}
          addressFolded={props.addressFolded}
          moreTrigger={props.moreTrigger}
          external={props.external}
          navigation={props.navigation}
          responsive={responsive}
          tools={tools}
          loading={props.loading}
          pictureInPicture={props.pictureInPicture}
          controller={controller}
          clearSite={clearSite}
          onRequestClearSite={() => setClearSiteConfirmOpen(true)}
        />
      ) : null}
      {clearSite === null || clearSite.site === null ? null : (
        <ConfirmDestructiveDialog
          open={clearSiteConfirmOpen}
          onOpenChange={setClearSiteConfirmOpen}
          title={`Clear cookies for ${clearSite.site}?`}
          description={`You will be signed out of ${clearSite.site} in Traycer, everywhere this account is signed in. Other sites are untouched.`}
          cascadeSummary={null}
          actionLabel="Clear cookies"
          isPending={false}
          blockedReason={null}
          onConfirm={() => {
            setClearSiteConfirmOpen(false);
            clearSite.clear();
          }}
        />
      )}
    </div>
  );
}

/**
 * The clear-site action for one tile. `null` hides the item outright, for the
 * two tiles that have no jar of their own to clear: a private session, whose
 * partition dies with the session and is shared with nothing, and
 * a screencast tile, which watches a context on the host.
 *
 * A `null` `site` keeps the item visible but disabled: the tile is on
 * `about:blank` or a devtools URL, so there is a jar but no site to name. That
 * is a state the user can leave by navigating, which is why it reads as
 * disabled rather than as an action that quietly disappeared.
 */
function browserClearSiteAction(
  controller: TileController,
): { readonly site: string | null; readonly clear: () => void } | null {
  const clear = controller.onClearSite;
  if (clear === null || controller.profile === "isolated") return null;
  const site = isWebOriginUrl(controller.url)
    ? registrableDomainForUrl(controller.url)
    : null;
  return { site, clear };
}

/**
 * The one shield a tile still shows. Saving logins is silent and always-on for
 * a `primary` tile - Chrome shows no badge for it either - so the only thing
 * left worth saying in the toolbar is that THIS session is private: it has
 * nothing to save, enable or clear, and closing it destroys the jar.
 */
function BrowserPrivateSessionShield() {
  const [open, setOpen] = useState(false);
  const copy = BROWSER_PRIVATE_SESSION_SHIELD_COPY;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <TooltipWrapper
        label={copy.headline}
        side="top"
        sideOffset={6}
        align="center"
      >
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label={`Saved logins: ${copy.headline}`}
            className="shrink-0"
          >
            <VenetianMask aria-hidden />
          </Button>
        </PopoverTrigger>
      </TooltipWrapper>
      <PopoverContent align="end" className="w-[min(80vw,20rem)] min-w-0">
        <PopoverHeader>
          <PopoverTitle>{copy.headline}</PopoverTitle>
          <PopoverDescription>{copy.detail}</PopoverDescription>
        </PopoverHeader>
      </PopoverContent>
    </Popover>
  );
}

function isFolded(group: HTMLDivElement | null): boolean {
  return group !== null && getComputedStyle(group).display === "none";
}

function BrowserMoreMenu(props: {
  readonly moreTrigger: RefObject<HTMLButtonElement | null>;
  readonly addressFolded: boolean;
  readonly rowRef: RefObject<HTMLDivElement | null> | undefined;
  readonly navigation: RefObject<HTMLDivElement | null>;
  readonly external: RefObject<HTMLDivElement | null>;
  readonly responsive: RefObject<HTMLDivElement | null>;
  readonly tools: RefObject<HTMLDivElement | null>;
  readonly loading: boolean;
  readonly pictureInPicture: BrowserPictureInPictureControl | null;
  readonly controller: TileController;
  readonly clearSite: { readonly site: string | null } | null;
  readonly onRequestClearSite: () => void;
}) {
  const controller = props.controller;
  const capabilities = controller.capabilities;
  const clearSite = props.clearSite;
  const { moreTrigger, addressFolded } = props;
  const choseAddress = useRef(false);
  const canOpenExternally = useCanOpenExternally(controller.url);
  const mobile = useIsMobileViewport();
  // The menu portal is outside the tile's container queries. A navigation
  // can mount the external action while the menu is already open.
  const [folded, setFolded] = useState({
    navigation: false,
    external: false,
    responsive: false,
    tools: false,
  });
  const { navigation, external, responsive, tools } = props;
  const row = props.rowRef;
  const measureGroups = useCallback(
    (menu: HTMLDivElement | null) => {
      if (menu === null) return;
      const measure = () => {
        setFolded({
          navigation: isFolded(navigation.current),
          external: canOpenExternally && isFolded(external.current),
          responsive: isFolded(responsive.current),
          tools: isFolded(tools.current),
        });
      };
      measure();
      // The row can cross a breakpoint with More still open.
      if (!row?.current) return;
      const observer = new ResizeObserver(measure);
      observer.observe(row.current);
      return () => observer.disconnect();
    },
    [canOpenExternally, navigation, external, responsive, tools, row],
  );
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) choseAddress.current = false;
      }}
    >
      <TooltipWrapper
        label="More browser controls"
        side="top"
        sideOffset={6}
        align="center"
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            data-viewport-action
            ref={moreTrigger}
            aria-label="More browser controls"
            className="shrink-0 @max-[2rem]/native-tools:w-[min(24px,100cqi)] @max-[2rem]/native-tools:overflow-hidden"
          >
            <EllipsisVertical aria-hidden />
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent
        ref={measureGroups}
        // Wait for the menu to release its focus trap before selecting the address.
        onCloseAutoFocus={(event) => {
          if (!choseAddress.current) return;
          choseAddress.current = false;
          event.preventDefault();
          controller.focusAddress();
        }}
        align="end"
        className="w-[var(--radix-dropdown-menu-content-available-width)] min-w-0 max-w-64 overflow-y-auto"
      >
        {addressFolded && capabilities.navigate ? (
          <DropdownMenuItem
            disabled={controller.disabled}
            onSelect={() => {
              choseAddress.current = true;
            }}
          >
            <Search />
            Browser address
          </DropdownMenuItem>
        ) : null}
        {folded.navigation ? (
          <BrowserNavigationItems
            controller={controller}
            loading={props.loading}
          />
        ) : null}
        {canOpenExternally && (folded.external || !mobile) ? (
          <BrowserOpenExternalButton url={controller.url} inMenu />
        ) : null}
        {folded.responsive && controller.viewport !== null ? (
          <DropdownMenuItem
            data-viewport-action
            disabled={controller.viewport.open === null}
            onSelect={() => controller.viewport?.open?.(moreTrigger.current)}
          >
            <MonitorSmartphone />
            Responsive viewport
          </DropdownMenuItem>
        ) : null}
        {folded.tools ? (
          <BrowserToolItems
            controller={controller}
            pictureInPicture={props.pictureInPicture}
          />
        ) : null}
        {capabilities.zoom ? (
          <>
            <BrowserZoomControls controller={controller} />
            <DropdownMenuSeparator />
          </>
        ) : null}
        {capabilities.siteInfo ? (
          <BrowserSiteInfoMenu url={controller.url} />
        ) : null}
        {clearSite === null ? null : (
          <DropdownMenuItem
            aria-label={browserClearSiteLabel(clearSite.site)}
            disabled={controller.disabled || clearSite.site === null}
            onSelect={props.onRequestClearSite}
          >
            <Cookie aria-hidden />
            {browserClearSiteLabel(clearSite.site)}
          </DropdownMenuItem>
        )}
        {capabilities.devtools ? (
          <>
            <DropdownMenuLabel className="mt-1">Developer</DropdownMenuLabel>
            <DropdownMenuItem
              aria-label="Open browser DevTools"
              disabled={controller.disabled}
              onSelect={controller.onOpenDevTools}
            >
              <Bug aria-hidden />
              Open DevTools
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function BrowserNavigationItems({
  controller,
  loading,
}: {
  readonly controller: TileController;
  readonly loading: boolean;
}) {
  const { capabilities, disabled } = controller;
  const stop = loading && capabilities.stop;
  return (
    <>
      {capabilities.back ? (
        <DropdownMenuItem
          disabled={disabled || !controller.canGoBack}
          onSelect={controller.onBack}
        >
          <ArrowLeft />
          Back
        </DropdownMenuItem>
      ) : null}
      {capabilities.forward ? (
        <DropdownMenuItem
          disabled={disabled || !controller.canGoForward}
          onSelect={controller.onForward}
        >
          <ArrowRight />
          Forward
        </DropdownMenuItem>
      ) : null}
      {capabilities.reload ? (
        <DropdownMenuItem
          disabled={disabled}
          onSelect={stop ? controller.onStop : controller.onReload}
        >
          {stop ? <X /> : <RotateCw />}
          {stop ? "Stop" : "Reload"}
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

function BrowserToolItems({
  controller,
  pictureInPicture,
}: {
  readonly controller: TileController;
  readonly pictureInPicture: BrowserPictureInPictureControl | null;
}) {
  const { annotation, computerName } = controller;
  return (
    <>
      {computerName !== null ? (
        <DropdownMenuLabel className="break-words">
          {computerName}
        </DropdownMenuLabel>
      ) : null}
      {controller.profile === "isolated" ? (
        <DropdownMenuLabel>
          {BROWSER_PRIVATE_SESSION_SHIELD_COPY.headline}
          <p className="whitespace-normal text-muted-foreground">
            {BROWSER_PRIVATE_SESSION_SHIELD_COPY.detail}
          </p>
        </DropdownMenuLabel>
      ) : null}
      {controller.capabilities.annotate && annotation !== null ? (
        <DropdownMenuItem
          disabled={!annotation.canStart && !annotation.isActive}
          onSelect={annotation.toggle}
        >
          <SquareMousePointer />
          {annotation.isActive ? "Stop annotating" : "Annotate page"}
        </DropdownMenuItem>
      ) : null}
      {pictureInPicture !== null ? (
        <DropdownMenuItem
          disabled={pictureInPicture.disabled}
          onSelect={pictureInPicture.convert}
        >
          <PictureInPicture2 />
          Convert to picture-in-picture
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

function browserClearSiteLabel(site: string | null): string {
  return site === null
    ? "Clear cookies for this site"
    : `Clear cookies for ${site}`;
}

function BrowserZoomControls(props: { readonly controller: TileController }) {
  const controller = props.controller;
  const disabled = controller.disabled || controller.zoomLocked;
  return (
    <DropdownMenuGroup
      aria-label={`Zoom controls, current zoom ${String(controller.zoomPercent)}%`}
      className="-mx-1 my-1 flex items-center gap-1.5 px-2 py-2"
    >
      <ZoomIn aria-hidden className="size-4 shrink-0" />
      <span className="me-auto text-ui-sm">Zoom</span>
      <DropdownMenuItem
        aria-label="Zoom out"
        className="size-7 shrink-0 justify-center border border-border p-0"
        disabled={disabled}
        onSelect={(event) => {
          event.preventDefault();
          controller.onZoomOut();
        }}
      >
        <Minus aria-hidden />
      </DropdownMenuItem>
      <span
        aria-atomic="true"
        aria-live="polite"
        className="min-w-10 text-center text-ui-sm tabular-nums text-muted-foreground"
      >
        {controller.zoomPercent}%
      </span>
      <DropdownMenuItem
        aria-label="Zoom in"
        className="size-7 shrink-0 justify-center border border-border p-0"
        disabled={disabled}
        onSelect={(event) => {
          event.preventDefault();
          controller.onZoomIn();
        }}
      >
        <Plus aria-hidden />
      </DropdownMenuItem>
      <DropdownMenuItem
        aria-label="Reset zoom"
        variant="muted"
        className="size-7 shrink-0 justify-center p-0"
        disabled={disabled}
        onSelect={(event) => {
          event.preventDefault();
          controller.onResetZoom();
        }}
      >
        <RotateCcw aria-hidden />
      </DropdownMenuItem>
    </DropdownMenuGroup>
  );
}

export function BrowserPictureInPictureButton(props: {
  readonly control: BrowserPictureInPictureControl;
}) {
  return (
    <TooltipWrapper
      label="Convert to picture-in-picture"
      side="top"
      sideOffset={6}
      align="center"
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Convert to picture-in-picture"
        data-testid="browser-convert-to-pip"
        disabled={props.control.disabled}
        onClick={props.control.convert}
      >
        <PictureInPicture2 />
      </Button>
    </TooltipWrapper>
  );
}

function BrowserAnnotateToggle(props: {
  readonly controller: BrowserAnnotationSessionController;
}) {
  const controller = props.controller;
  return (
    <TooltipWrapper
      label={controller.isActive ? "Stop annotating" : "Annotate page"}
      side="top"
      sideOffset={6}
      align="center"
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Annotate page"
        aria-pressed={controller.isActive}
        disabled={!controller.canStart && !controller.isActive}
        onClick={controller.toggle}
      >
        <SquareMousePointer aria-hidden />
      </Button>
    </TooltipWrapper>
  );
}

function BrowserSiteInfoMenu(props: { readonly url: string }) {
  const [open, setOpen] = useState(false);
  const isWebOrigin = isWebOriginUrl(props.url);
  const originTitle = isWebOrigin ? "Web page" : "Local page";
  const originDetail = isWebOrigin
    ? "Served over the network from this page's origin."
    : "Not loaded from a web address (for example, a blank tab or an internal page).";
  return (
    <DropdownMenuSub open={open} onOpenChange={setOpen}>
      <DropdownMenuSubTrigger
        aria-label={`Site information. ${originTitle}. ${originDetail}`}
        className="grid grid-cols-[1rem_minmax(0,1fr)_auto_1rem] items-center [&>svg:last-child]:m-0 [&>svg:last-child]:justify-self-end"
        onClick={() => setOpen(true)}
      >
        <Info aria-hidden className="size-4" />
        <span className="min-w-0 truncate">Site information</span>
        <span className="min-w-0 truncate text-end text-ui-xs text-muted-foreground group-data-open:text-accent-foreground">
          {originTitle}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        sideOffset={8}
        alignOffset={-4}
        layout="panel"
        className="w-[min(80vw,18rem)] min-w-0 space-y-3"
      >
        <BrowserSiteInfoRow title={originTitle} detail={originDetail} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function BrowserSiteInfoRow(props: {
  readonly title: string;
  readonly detail: string;
}) {
  return (
    <div>
      <div className="font-medium text-foreground">{props.title}</div>
      <div className="mt-0.5 text-ui-xs text-muted-foreground">
        {props.detail}
      </div>
    </div>
  );
}

function isWebOriginUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function BrowserResponsiveToggle({
  controller,
}: {
  readonly controller: TileController;
}) {
  const viewport = controller.viewport;
  if (viewport === null) return null;
  const { setTrigger } = viewport;
  return (
    <TooltipWrapper
      label="Responsive viewport"
      side="bottom"
      sideOffset={undefined}
      align={undefined}
    >
      <FocusKeepingButton
        ref={setTrigger}
        variant="ghost"
        size="icon-sm"
        data-viewport-action
        aria-label="Responsive viewport"
        aria-expanded={viewport.expanded}
        disabled={viewport.open === null}
        onClick={(event) => viewport.open?.(event.currentTarget)}
      >
        <MonitorSmartphone />
      </FocusKeepingButton>
    </TooltipWrapper>
  );
}
