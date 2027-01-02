import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Toaster as Sonner, toast, type ToasterProps } from "sonner";
import { createPortal, flushSync } from "react-dom";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { DismissableLayer } from "radix-ui/internal";
import {
  CircleCheckIcon,
  InfoIcon,
  TriangleAlertIcon,
  OctagonXIcon,
} from "lucide-react";
import {
  noticeLift,
  subscribeNoticeLift,
} from "@/components/ui/notice-clearance";
import { ProgressToastIcon } from "@/components/ui/progress-toast-icon";
import { cn } from "@/lib/utils";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { isPhoneOrTabletBrowser } from "@/hooks/ui/use-coarse-pointer";
import { useKeyboardCoversPageWhen } from "@/hooks/ui/use-virtual-keyboard-inset";
import { canvasDevice } from "@/components/canvas-artifact/canvas-model";
import { getResolvedTheme, subscribeResolvedTheme } from "@/lib/theme-applier";
import { APP_HEADER_HEIGHT } from "@/components/layout/header/app-header-height";
import {
  listTileRects,
  subscribeTileRects,
} from "@/lib/browser-view/tiles/tile-rect-registry";
import {
  DEFAULT_TOASTER_ANCHOR,
  pickToasterAnchor,
  type ToasterAnchor,
  type ToasterSize,
} from "@/components/ui/toaster-anchor";
// Unlayered overrides for sonner's runtime-injected stylesheet (touch close
// button placement, modal pointer-events, and description colour - see the
// file).
import "./sonner.css";

const TOAST_CLASS_NAME = cn("cn-toast", "group/toast");
// Sonner itself always shows the close button. Hiding it until hover only
// makes sense for a fine pointer, so the hide is scoped to
// `not-pointer-coarse` - the app's touch convention, the same `pointer-coarse`
// the mobile header keys its touch chrome on. A coarse pointer keeps sonner's
// own visibility, and the button is tappable, even on a device that can also
// hover. (Sonner's stylesheet uses the stricter `(hover: none) and (pointer:
// coarse)`, but only to reset its own lift transform.)
// There the 20px glyph also gets a 44px hit area: a pseudo-element square
// centred on it, so the visual size and sonner's corner transform are
// untouched (the pseudo-element moves with the button). Sized outright rather
// than inset, because an inset measures from inside the button's border.
//
// A collapsed stack's back toasts are hidden by sonner with `opacity: 0` on
// their children and nothing else, so without the hide above their close
// buttons stay tappable while invisible - and they peek out past the front
// toast. The last rule takes them out of hit testing; it outranks every
// reveal on specificity, and on desktop hovering the toaster expands the
// stack first, so it never fights a hover reveal.
const TOAST_CLOSE_BUTTON_CLASS_NAME = cn(
  "not-pointer-coarse:pointer-events-none",
  "not-pointer-coarse:opacity-0",
  "pointer-coarse:after:absolute",
  "pointer-coarse:after:top-1/2",
  "pointer-coarse:after:left-1/2",
  "pointer-coarse:after:size-11",
  "pointer-coarse:after:-translate-x-1/2",
  "pointer-coarse:after:-translate-y-1/2",
  "group-hover/toast:pointer-events-auto",
  "group-hover/toast:opacity-100",
  "group-focus-within/toast:pointer-events-auto",
  "group-focus-within/toast:opacity-100",
  "focus-visible:pointer-events-auto",
  "focus-visible:opacity-100",
  "group-data-[expanded=false]/toast:group-data-[front=false]/toast:pointer-events-none",
);
const TOAST_CANCEL_BUTTON_CLASS_NAME = cn(
  "border border-border bg-background text-foreground",
  // Not `hover:bg-muted`: the button is `bg-background`, and the five flat
  // light presets define `--muted` as exactly that, so the hover was a no-op
  // there. The fill IS the whole state change here - the border is static.
  "hover:bg-foreground/5",
);
const INTERACTIVE_ELEMENT_SELECTOR =
  "button, a, input, textarea, select, [role='button']";
const NOTIFICATION_TOAST_ACTION_SELECTOR = "[data-notification-toast-action]";
/** Words beside a notice's action, which a press on them does not take. */
const TOAST_WORDS_ONLY_SELECTOR = "[data-toast-words-only]";
const ERROR_TOAST_TEXT_SELECTOR =
  "[data-sonner-toast]:is([data-type='error'], [data-type='warning']) :is([data-title], [data-description])";
// The outer `<section>` sonner renders is a static, zero-height wrapper -
// the fixed, painted surface is one `<ol data-sonner-toaster>` per toast
// position, and sonner (2.0.8) mounts each only once a toast exists for
// that position. Size is measured from those lists so toast placement can
// prefer anchors that miss live browser tiles.
const SONNER_TOASTER_LIST_SELECTOR = "[data-sonner-toaster]";
// The installed phone app, and the website at phone width or on a phone, show
// toasts at the top, where a notification is expected on a phone and no on-screen keyboard
// covers it; sonner derives swipe-up-to-dismiss from the position. iOS Safari
// slides the website's page up for the keyboard, so there the offset follows
// `--visible-top`, which only the website writes.
// The toaster is `fixed` and paints above everything, so it is offset past
// the app header rather than over it - the header row sits directly under
// `#root`'s top inset and never scrolls. The extra 1.5rem keeps the close
// button's touch hit area clear of the header's, with room to spare: the
// button now sits INSIDE the card on a coarse pointer (`sonner.css`), so its
// 44px hit area reaches 4px above the toast rather than the 18px sonner's own
// off-corner placement produced, and the header's own 44px hit areas overhang
// its 40px row by 2px.
const PHONE_TOASTER_ANCHOR: ToasterAnchor = "top-center";
const PHONE_TOASTER_TOP = `calc(var(--safe-area-inset-top) + ${APP_HEADER_HEIGHT} + 1.5rem + var(--visible-top, 0px))`;
// Both offsets: sonner reads `mobileOffset` at <=600px and `offset` above
// it, and a phone in landscape is wider than that.
const PHONE_TOASTER_OFFSET = { top: PHONE_TOASTER_TOP };
// A wider website can be a tablet, whose keyboard covers the foot of the page
// without shrinking it. 1.5rem is sonner's own offset. `offset` alone: at
// <=600px the website is at phone width.
const WEB_TOASTER_OFFSET = {
  bottom:
    "calc(1.5rem + max(var(--safe-area-inset-bottom), var(--keyboard-inset)))",
};

/** Which edge the toasts stand on, and when they wait out of sight. */
function useToasterPlace() {
  // Read at render, not at module load: the entries set these before the
  // first render, which is after this module has been imported.
  const website = isWebApp();
  const phoneWidth = useIsMobileViewport();
  // A phone in landscape is wider than phone width, and what is typed into
  // fills the foot of its screen.
  const onPhone =
    website &&
    (phoneWidth ||
      canvasDevice(isPhoneOrTabletBrowser(), window.screen) === "phone");
  const atTop = isMobileApp() || onPhone;
  const wideOffset = website ? WEB_TOASTER_OFFSET : undefined;
  // On the website at phone width toasts stand over the open menu's first
  // rows. They wait out of sight, not dismissed: hidden, not removed, so
  // sonner keeps their measured places.
  const navOpen = useMobileNavStore((state) => state.open);
  const underMenu = website && phoneWidth && navOpen;
  // With the keyboard up, a card that waits for the person would stay on what
  // they type. `sonner.css` keeps those out of sight until it goes.
  const keyboardUp = useKeyboardCoversPageWhen(onPhone);
  return { atTop, wideOffset, underMenu, keyboardUp, menuOpen: navOpen };
}

// Sonner's own three, and one for each offer that can wait behind Settings: a
// hidden card still takes its place in the stack.
const VISIBLE_TOASTS_WITH_HIDDEN_OFFERS = 6;

function visibleToastCount(
  configured: ToasterProps["visibleToasts"],
  offerHidden: boolean,
): number | undefined {
  return (
    configured ?? (offerHidden ? VISIBLE_TOASTS_WITH_HIDDEN_OFFERS : undefined)
  );
}

const Toaster = ({ ...props }: ToasterProps) => {
  const [accountGeneration, setAccountGeneration] = useState(0);
  // Clear the outgoing account's toasts before effects announce the new state.
  useLayoutEffect(
    () =>
      useAuthStore.subscribe((next, previous) => {
        if (next.contextMetadata?.userId !== previous.contextMetadata?.userId) {
          toast.dismiss();
          // Retire Sonner's pending dismissals before a new account can reuse an id.
          flushSync(() => setAccountGeneration((generation) => generation + 1));
        }
      }),
    [],
  );
  const resolvedTheme = useSyncExternalStore(
    subscribeResolvedTheme,
    getResolvedTheme,
    getResolvedTheme,
  );
  const sectionRef = useRef<HTMLElement | null>(null);
  // Sonner mounts the `<ol>` only while a toast exists (see the selector
  // comment above), so this is also the "is a toast currently visible" flag
  // - `recomputeAnchor` reads it to honor invariant 10's other half:
  // don't re-anchor a toaster a toast is already showing on.
  const toastVisibleRef = useRef(false);
  const [moveInvitationVisible, setMoveInvitationVisible] = useState(false);
  // A hidden import still occupies a slot. Expand the stack to keep the
  // other notices readable whether Settings or a move is covering it.
  const [offerHidden, setOfferHidden] = useState(false);
  // The toaster's own last-measured rect, cached across the `<ol>` mounting
  // and unmounting so a prospective anchor rect never has to hardcode a
  // size - see `toaster-anchor.ts`.
  const toasterSizeRef = useRef<ToasterSize | null>(null);
  const [anchor, setAnchor] = useState<ToasterAnchor>(DEFAULT_TOASTER_ANCHOR);
  const { atTop, wideOffset, underMenu, keyboardUp, menuOpen } =
    useToasterPlace();
  const mobileApp = isMobileApp();
  const lift = useSyncExternalStore(
    subscribeNoticeLift,
    () => noticeLift(anchor),
    () => null,
  );
  let offset: ToasterProps["offset"] = wideOffset;
  if (atTop) offset = PHONE_TOASTER_OFFSET;
  else if (lift !== null) {
    offset = {
      bottom: wideOffset ? `max(${wideOffset.bottom}, ${lift}px)` : lift,
    };
  }

  const recomputeAnchor = useCallback(() => {
    if (toastVisibleRef.current) return;
    setAnchor(
      pickToasterAnchor({
        toasterSize: toasterSizeRef.current,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        tileRects: listTileRects(),
      }),
    );
  }, []);

  useEffect(() => {
    const section = sectionRef.current;
    if (section === null) return;
    const sync = (): void => {
      const first = section.querySelector<HTMLElement>(
        SONNER_TOASTER_LIST_SELECTOR,
      );
      if (first !== null) {
        const rect = first.getBoundingClientRect();
        toasterSizeRef.current = { width: rect.width, height: rect.height };
      }
      const wasVisible = toastVisibleRef.current;
      toastVisibleRef.current = first !== null;
      if (wasVisible && first === null) recomputeAnchor();
      // The invitation can outlive the Start page. Keep timed notices readable
      // beside it, whichever arrived first, until the invitation leaves.
      setMoveInvitationVisible(
        section.querySelector("[data-move-invitation]") !== null,
      );
      setOfferHidden(
        section.querySelector('[data-offer-behind="true"]') !== null,
      );
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(section, {
      childList: true,
      subtree: true,
      attributeFilter: ["data-offer-behind"],
    });
    return () => {
      observer.disconnect();
    };
  }, [accountGeneration, recomputeAnchor]);

  useEffect(() => subscribeTileRects(recomputeAnchor), [recomputeAnchor]);

  const toaster = (
    <DismissableLayer.Branch
      data-slot="toaster-branch"
      data-keyboard-up={keyboardUp}
      onClick={activateNotificationToastSurface}
      onMouseDown={keepFocusOffPressedToastButton}
      onPointerDownCapture={allowErrorToastTextSelection}
    >
      <Sonner
        key={accountGeneration}
        ref={sectionRef}
        className={cn("toaster group", underMenu && "invisible")}
        icons={{
          success: <CircleCheckIcon className="size-4" />,
          info: <InfoIcon className="size-4" />,
          warning: <TriangleAlertIcon className="size-4" />,
          error: <OctagonXIcon className="size-4" />,
          loading: <ProgressToastIcon />,
        }}
        style={
          {
            "--normal-bg": "var(--popover)",
            "--normal-text": "var(--popover-foreground)",
            "--normal-border": "var(--border)",
            "--border-radius": "var(--radius)",
          } as React.CSSProperties
        }
        toastOptions={{
          classNames: {
            toast: TOAST_CLASS_NAME,
            closeButton: TOAST_CLOSE_BUTTON_CLASS_NAME,
            cancelButton: TOAST_CANCEL_BUTTON_CLASS_NAME,
          },
        }}
        {...props}
        // A stack shows its newest notice alone, and that may be one the menu hides.
        expand={
          props.expand ??
          (moveInvitationVisible || offerHidden || (mobileApp && menuOpen))
        }
        visibleToasts={visibleToastCount(props.visibleToasts, offerHidden)}
        theme={props.theme ?? resolvedTheme}
        closeButton={props.closeButton ?? true}
        position={props.position ?? (atTop ? PHONE_TOASTER_ANCHOR : anchor)}
        offset={props.offset ?? offset}
        mobileOffset={props.mobileOffset ?? offset}
      />
    </DismissableLayer.Branch>
  );
  // Beside the app rather than in it: the open drawer makes the app inert, and
  // the drawer's own task list raises notices with buttons to press (`overMenu`).
  return mobileApp ? createPortal(toaster, document.body) : toaster;
};

// A pressed button takes focus and then leaves with its toast, and Sonner hands
// focus back only once no toast is left. Someone who clicks Undo goes on typing
// where they were.
function keepFocusOffPressedToastButton(
  event: React.MouseEvent<HTMLDivElement>,
): void {
  const target = event.target;
  if (target instanceof Element && target.closest("button") !== null) {
    event.preventDefault();
  }
}

function allowErrorToastTextSelection(
  event: React.PointerEvent<HTMLDivElement>,
): void {
  if (event.pointerType !== "mouse" || event.button !== 0) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.closest(INTERACTIVE_ELEMENT_SELECTOR) !== null) return;
  if (target.closest(ERROR_TOAST_TEXT_SELECTOR) === null) return;

  // Sonner can start a swipe and disable selection before any text is highlighted.
  event.stopPropagation();
}

function activateNotificationToastSurface(
  event: React.MouseEvent<HTMLDivElement>,
): void {
  const target = event.target;
  if (!(target instanceof Element)) return;

  const interactiveTarget = target.closest(INTERACTIVE_ELEMENT_SELECTOR);
  const toastSurface = target.closest("[data-sonner-toast]");
  const action = toastSurface?.querySelector<HTMLButtonElement>(
    NOTIFICATION_TOAST_ACTION_SELECTOR,
  );
  if (interactiveTarget !== null) return;
  if (target.closest(TOAST_WORDS_ONLY_SELECTOR) !== null) return;

  if (action === undefined || action === null) return;
  action.click();
}

export { Toaster };
