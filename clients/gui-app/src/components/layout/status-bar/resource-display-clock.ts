import { getDesktopAppResourceSnapshot } from "@/hooks/resources/use-desktop-app-resource-usage";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import { resourceDisplayLifecycle as lifecycle } from "@/lib/resources/resource-display-lifecycle";
import { attributedProjection } from "@/lib/resources/headline-resource-summary";
import type { DesktopAppResourceUsage } from "@/lib/resources/desktop-app-resource-usage";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import {
  resourcesRegistry,
  resourcePanelReaders,
  EMPTY_GLOBAL_RESOURCE_PROJECTION,
  type ResourceHeader,
} from "@/stores/resources/resources-registry";

export interface ResourceDisplayBinding {
  readonly hostId: string | null;
  readonly client: object | null;
  readonly viewer: number;
  readonly local: boolean;
  readonly hasExplicitPick: boolean;
  readonly precheck: boolean;
}
export interface ResourceDisplayCut {
  readonly header: ResourceHeader;
  readonly unsupported: boolean;
  readonly desktop: DesktopAppResourceUsage | null;
}
interface Display {
  readonly binding: ResourceDisplayBinding;
  readonly readers: Set<() => void>;
  cut: ResourceDisplayCut;
  seeded: boolean;
}

// Each renderer owns one clock. A second form or a tooltip must see exactly
// what an existing reader of the same binding saw, even between deliveries.
const displays = new Set<Display>();
let disconnect: (() => void) | null = null;
let stopClock: (() => void) | null = null;
let live = false;

export function isResourceDisplayLive() {
  return live;
}

function findDisplay(binding: ResourceDisplayBinding) {
  for (const display of displays) {
    const b = display.binding;
    if (
      b.hostId === binding.hostId &&
      b.client === binding.client &&
      b.viewer === binding.viewer &&
      b.local === binding.local &&
      b.hasExplicitPick === binding.hasExplicitPick &&
      b.precheck === binding.precheck
    )
      return display;
  }
  return null;
}

export function displayedResources(
  binding: ResourceDisplayBinding | null,
): ResourceDisplayCut | null {
  if (!binding) return null;
  if (!live) return findDisplay(binding)?.cut ?? null;
  return {
    header: resourcesRegistry.getLiveResourceHeader(),
    desktop: binding.local ? getDesktopAppResourceSnapshot() : null,
    unsupported:
      binding.precheck ||
      resourcesRegistry.getGlobalScopeSupport(binding.hostId) === "unsupported",
  };
}

function readHost(binding: ResourceDisplayBinding) {
  const streamed =
    binding.viewer === currentViewerGeneration()
      ? resourcesRegistry.getResourceHeader(binding)
      : null;
  const unsupported =
    binding.precheck ||
    (streamed !== null &&
      resourcesRegistry.getGlobalScopeSupport(binding.hostId) ===
        "unsupported");
  const header = attributedProjection({
    scopeHostId: binding.hostId,
    hasExplicitPick: binding.hasExplicitPick,
    streamed: streamed ?? EMPTY_GLOBAL_RESOURCE_PROJECTION,
  });
  return { header, unsupported };
}

function capture(
  binding: ResourceDisplayBinding,
  host: Pick<ResourceDisplayCut, "header" | "unsupported">,
  enabled: boolean,
): ResourceDisplayCut {
  // A scope change can clear the old reading while asleep. The new
  // binding takes its first reading on the visible, unlocked return.
  if (!enabled)
    return {
      header: EMPTY_GLOBAL_RESOURCE_PROJECTION,
      unsupported: host.unsupported,
      desktop: null,
    };
  return {
    ...host,
    desktop: binding.local ? getDesktopAppResourceSnapshot() : null,
  };
}

function canSample() {
  return lifecycle.canPause() && isDocumentVisible();
}

function notifyReaders(changed: Iterable<Display>) {
  for (const display of changed) for (const notify of display.readers) notify();
}

function hostDelivered() {
  if (!live) {
    saveReadings(false);
    return;
  }
  // The first reading may arrive while open, followed by an empty
  // same-client probe at close. Its replay still has to wait for a tick.
  for (const display of displays) {
    if (!display.seeded)
      display.seeded = readHost(display.binding).header.sampledAt !== null;
  }
  notifyReaders(displays);
}

function saveReadings(force: boolean) {
  const changed: Display[] = [];
  for (const display of displays) {
    const { cut, binding } = display;
    const host = readHost(binding);
    // A second trigger may re-probe the same transport. Its temporary
    // unsampled header and the replay that follows are ordinary stock
    // inputs. Only a new binding's first sample can seed between ticks.
    const first = !display.seeded && host.header.sampledAt !== null;
    const invalidated =
      (host.header === EMPTY_GLOBAL_RESOURCE_PROJECTION &&
        cut.header !== host.header) ||
      host.header.hostId !== cut.header.hostId ||
      host.unsupported !== cut.unsupported;
    if (!force && !first && !invalidated) continue;
    const next = capture(binding, host, force || canSample());
    // A live reading can consume the binding's first sample before the
    // saved header names its host. Replacing that header cannot undo it.
    display.seeded ||= next.header.sampledAt !== null;
    if (
      next.header === cut.header &&
      next.unsupported === cut.unsupported &&
      next.desktop === cut.desktop
    )
      continue;
    display.cut = next;
    changed.push(display);
  }
  // Save every binding before a synchronous selector can run.
  notifyReaders(changed);
}

function tick() {
  if (canSample()) saveReadings(true);
}

function updateClock() {
  const open = resourcePanelReaders.getState() > 0;
  const active = displays.size > 0 && lifecycle.canPause();
  const wasLive = live;
  live = active && open && isDocumentVisible();
  if (!active || open) {
    stopClock?.();
    stopClock = null;
    // Freeze the last visible inputs when a live panel is covered.
    if (live && !wasLive) hostDelivered();
    if (!live && wasLive) saveReadings(true);
    return;
  }
  if (stopClock) return;
  stopClock = startVisibleInterval({
    tick,
    intervalMs: 5000,
    fireOnShow: true,
  });
  // On last close take the current reading and give it a full period.
  tick();
}

export function holdResourceDisplay(
  binding: ResourceDisplayBinding,
  notify: () => void,
) {
  let display = findDisplay(binding);
  if (!display) {
    const cut = capture(binding, readHost(binding), canSample());
    display = {
      binding,
      cut,
      seeded: cut.header.sampledAt !== null,
      readers: new Set(),
    };
    displays.add(display);
  }
  display.readers.add(notify);
  if (!disconnect) {
    const detach = lifecycle.subscribe(updateClock);
    const unwatch = subscribeDocumentVisibility(updateClock);
    const releasePanel = resourcePanelReaders.subscribe(updateClock);
    const release = resourcesRegistry.subscribeGlobal(hostDelivered);
    disconnect = () => {
      release();
      releasePanel();
      unwatch();
      detach();
    };
  }
  updateClock();
  notify();
  return () => {
    display.readers.delete(notify);
    if (!display.readers.size) displays.delete(display);
    if (!displays.size) {
      disconnect?.();
      disconnect = null;
    }
    updateClock();
  };
}
