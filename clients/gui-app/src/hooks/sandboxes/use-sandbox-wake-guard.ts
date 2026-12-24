import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  type KeyboardEvent,
} from "react";
import { usePricedPress } from "@/components/host/priced-press";
import { useSandboxHostPayer } from "@/hooks/sandboxes/use-on-team-sandbox";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  sandboxWakeCost,
  type SandboxWakeCost,
  type SandboxWakeSubject,
} from "@/lib/sandboxes/sandbox-wake-cost";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";

export interface SandboxWakeGuard {
  /**
   * The price a surface with `priceOnScreen` shows beside the control; `null`
   * where it is not known, the wake is free, or on the phone.
   */
  readonly price: string | null;
  /** What the wake costs, once a press brought it up: `SandboxWakeOffer`. */
  readonly offer: SandboxWakeCost | null;
  /** For the element around every control that wakes this sandbox. */
  readonly presses: {
    readonly onPointerDownCapture: () => void;
    readonly onKeyDownCapture: (event: KeyboardEvent) => void;
  };
  /** `presses` for the element around a text editor and its Send. */
  readonly boxPresses: {
    readonly onPointerDownCapture: () => void;
    readonly onKeyDownCapture: (event: KeyboardEvent) => void;
  };
  /** The press ends now, and what it starts asks `admits` after a wait. */
  readonly takePress: () => void;
  /**
   * Whether the press that ends now, or the one taken, may wake the sandbox.
   * One that may not brings up what the wake costs, for the next to answer.
   */
  readonly admits: () => boolean;
  /** Takes the offer off again, as a menu that held it closes. */
  readonly dismiss: () => void;
}

/** `usePaidStartGuard` over a sandbox that exists, for the controls that wake it. */
export function useSandboxWakeGuard(input: {
  /** `null` while the sandbox is not read. */
  readonly sandbox: SandboxWakeSubject | null;
  /** Whose credits it uses; `null` reads it from the host's directory row. */
  readonly configuration: StageConfiguration | null;
  /** The surface names the price of an hour awake beside the control. */
  readonly priceOnScreen: boolean;
}): SandboxWakeGuard {
  const { sandbox } = input;
  const hostPayer = useSandboxHostPayer(sandbox?.hostId ?? null);
  const configuration = input.configuration ?? hostPayer;
  const cost = useMemo(
    () => sandboxWakeCost(sandbox, configuration),
    [configuration, sandbox],
  );
  return usePaidStartGuard(cost, input.priceOnScreen);
}

/**
 * A paid sandbox is started or woken only by a press that began with its price
 * on screen, and at that price; `cost` null asks nothing. The phone's own
 * layout starts on one press. The same guard is returned until what it offers
 * changes, for a toast that holds it.
 */
export function usePaidStartGuard(
  cost: SandboxWakeCost | null,
  priceOnScreen: boolean,
): SandboxWakeGuard {
  const press = usePricedPress();
  const [asked, setAsked] = useState(false);
  const phone = useIsMobileViewport();
  const dismiss = useCallback((): void => {
    press.reset();
    setAsked(false);
  }, [press]);
  const costKey = cost === null ? null : cost.key;
  // An offer has to be seen before a press can answer it, a changed one too.
  useLayoutEffect(() => {
    if (asked && costKey !== null) press.offerBroughtUp();
  }, [asked, costKey, press]);
  return useMemo((): SandboxWakeGuard => {
    const shown =
      cost !== null && (asked || (priceOnScreen && cost.priced))
        ? cost.key
        : null;
    return {
      price:
        !phone && priceOnScreen && cost !== null && cost.priced
          ? cost.cost
          : null,
      offer: asked ? cost : null,
      presses: {
        onPointerDownCapture: () => press.begin(shown),
        onKeyDownCapture: (event) => press.key(event, shown),
      },
      boxPresses: {
        onPointerDownCapture: () => press.begin(shown),
        onKeyDownCapture: (event) => press.boxKey(event, shown),
      },
      takePress: () => press.take(shown),
      admits: () => {
        if (phone || cost === null) return true;
        if (press.answersOffer(shown)) {
          setAsked(false);
          return true;
        }
        setAsked(true);
        return false;
      },
      dismiss,
    };
  }, [asked, cost, dismiss, phone, press, priceOnScreen]);
}
