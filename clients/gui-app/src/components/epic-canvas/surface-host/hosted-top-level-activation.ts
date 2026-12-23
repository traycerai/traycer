/**
 * A hosted tile body is a SIBLING of the physical top-level wrappers, not a
 * descendant, so it resolves its own owning tab from the event target.
 * `refsMatch`/`refIsFocused` live here so `top-level-tab-host.tsx` shares them.
 */
import {
  tabRefKey,
  type SplitSide,
  type StripItem,
} from "@/stores/tabs/layout";
import type { HeaderTab, TabRef } from "@/stores/tabs/types";
import { resolveHostedTileOwningTab } from "@/components/epic-canvas/surface-host/hosted-tile-resolver";

export interface HostedTopLevelActivationContext {
  /**
   * The strip tab each top-level surface is selected as, by the surface's
   * ref key: its own tab, or for a draft's pending task, the draft.
   */
  readonly tabsByRefKey: ReadonlyMap<string, HeaderTab>;
  readonly activeItem: StripItem | null;
  /** Activates `tab`, the owner of the surface keyed `surfaceKey`. */
  readonly activate: ((tab: HeaderTab, surfaceKey: string) => void) | null;
}

export function refsMatch(ref: TabRef | SplitSide, tab: HeaderTab): boolean {
  const candidate = ref.kind === "tab" ? ref.ref : ref;
  return (
    candidate.kind === tab.kind && "id" in candidate && candidate.id === tab.id
  );
}

export function refIsFocused(
  activeItem: StripItem | null,
  tab: HeaderTab,
): boolean {
  if (activeItem === null) return false;
  if (activeItem.kind === "tab") return refsMatch(activeItem.ref, tab);
  const focused =
    activeItem.focusedSide === "left" ? activeItem.left : activeItem.right;
  return refsMatch(focused, tab);
}

export function activateHostedTopLevelSurface(
  target: EventTarget | null,
  defaultPrevented: boolean,
  context: HostedTopLevelActivationContext,
): void {
  if (defaultPrevented || context.activate === null) return;
  if (!(target instanceof Element)) return;
  const owningTab = resolveHostedTileOwningTab(target);
  if (owningTab === null) return;
  const surfaceKey = tabRefKey(owningTab);
  const tab = context.tabsByRefKey.get(surfaceKey);
  if (tab === undefined || refIsFocused(context.activeItem, tab)) return;
  context.activate(tab, surfaceKey);
}

/**
 * `owner` names the tile whose tab activates; `target` is what the person
 * pressed or focused, which keeps its focus through the activation.
 */
type HostedTopLevelActivationClaim = (
  owner: EventTarget | null,
  target: EventTarget | null,
  defaultPrevented: boolean,
) => void;

interface HostedTopLevelActivationClaims {
  readonly claimFocus: HostedTopLevelActivationClaim;
  readonly claimPointerDown: HostedTopLevelActivationClaim;
}

let hostedTopLevelActivationClaims: HostedTopLevelActivationClaims | null =
  null;

export function registerHostedTopLevelActivationClaims(
  claims: HostedTopLevelActivationClaims,
): () => void {
  hostedTopLevelActivationClaims = claims;
  return () => {
    if (hostedTopLevelActivationClaims === claims) {
      hostedTopLevelActivationClaims = null;
    }
  };
}

export function claimHostedTopLevelActivationFocus(
  owner: EventTarget | null,
  target: EventTarget | null,
  defaultPrevented: boolean,
): void {
  hostedTopLevelActivationClaims?.claimFocus(owner, target, defaultPrevented);
}

export function claimHostedTopLevelActivationPointerDown(
  owner: EventTarget | null,
  target: EventTarget | null,
  defaultPrevented: boolean,
): void {
  hostedTopLevelActivationClaims?.claimPointerDown(
    owner,
    target,
    defaultPrevented,
  );
}
