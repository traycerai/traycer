import type {
  JsonValue,
  PerWindowLandingDraft,
  PerWindowSnapshot,
} from "../../ipc-contracts/window-types";
import { buildDraftInitialRoute } from "../ipc/ipc-parsers";

export function isLandingDraftOpenHere(draft: PerWindowLandingDraft): boolean {
  return draft.closed !== true && draft.closedOnThisDevice !== true;
}

export function isLandingDraftRoute(
  route: string | null | undefined,
  draftId: string,
): boolean {
  return route?.split(/[?#]/u, 1)[0] === buildDraftInitialRoute(draftId);
}

/** Keep locally closed content, but never select its stale draft route. */
export function clearClosedLandingSelection(
  snapshot: PerWindowSnapshot,
): PerWindowSnapshot {
  const selected = snapshot.landingDrafts.find(
    (draft) => draft.id === snapshot.activeLandingDraftId,
  );
  const closedRoute = snapshot.landingDrafts.some(
    (draft) =>
      !isLandingDraftOpenHere(draft) &&
      isLandingDraftRoute(snapshot.activeRoute, draft.id),
  );
  const activeLandingDraftId =
    selected !== undefined && !isLandingDraftOpenHere(selected)
      ? null
      : snapshot.activeLandingDraftId;
  if (!closedRoute)
    return activeLandingDraftId === snapshot.activeLandingDraftId
      ? snapshot
      : { ...snapshot, activeLandingDraftId };
  const activeRoute =
    activeLandingDraftId !== null &&
    snapshot.landingDrafts.some(
      (draft) =>
        draft.id === activeLandingDraftId && isLandingDraftOpenHere(draft),
    )
      ? buildDraftInitialRoute(activeLandingDraftId)
      : snapshot.neutralActiveRoute?.startsWith("/draft/") === true
        ? null
        : (snapshot.neutralActiveRoute ?? null);
  return activeLandingDraftId === snapshot.activeLandingDraftId &&
    activeRoute === snapshot.activeRoute
    ? snapshot
    : { ...snapshot, activeLandingDraftId, activeRoute };
}

/** `landing` with the open draft its route names selected, if none is. */
export function selectRoutedLandingDraft<
  Landing extends Pick<
    PerWindowSnapshot,
    "landingDrafts" | "activeLandingDraftId" | "activeRoute"
  >,
>(landing: Landing): Landing {
  if (landing.activeLandingDraftId !== null) return landing;
  const routed = landing.landingDrafts.find(
    (draft) =>
      isLandingDraftOpenHere(draft) &&
      isLandingDraftRoute(landing.activeRoute, draft.id),
  );
  return routed === undefined
    ? landing
    : { ...landing, activeLandingDraftId: routed.id };
}

/**
 * `landing` with one open draft left open: the one in front, else the newest.
 * The rest keep their text in the Drafts control.
 */
export function keepFrontLandingDraftOpen<
  Landing extends Pick<
    PerWindowSnapshot,
    "landingDrafts" | "activeLandingDraftId"
  >,
>(landing: Landing): Landing {
  const open = landing.landingDrafts.filter(isLandingDraftOpenHere);
  if (open.length < 2) return landing;
  const front =
    open.find((draft) => draft.id === landing.activeLandingDraftId) ??
    open.reduce((newest, draft) =>
      draft.lastTouchedAt >= newest.lastTouchedAt ? draft : newest,
    );
  return {
    ...landing,
    landingDrafts: landing.landingDrafts.map((draft) =>
      draft === front || !isLandingDraftOpenHere(draft)
        ? draft
        : { ...draft, closedOnThisDevice: true },
    ),
  };
}

type JsonObject = { readonly [key: string]: JsonValue };

function object(value: JsonValue | undefined): JsonObject | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

function draft(value: JsonValue | undefined): JsonObject | null {
  const ref = object(value);
  return ref?.kind === "draft" && typeof ref.id === "string" ? ref : null;
}

/** A saved strip shows a tab: any strip item, or History or Settings open. */
export function stripShowsTabs(value: JsonValue | null | undefined): boolean {
  const layout = object(value ?? null);
  const system = object(layout?.systemTabs);
  return (
    [layout?.items, layout?.stripOrder].some(
      (list) => Array.isArray(list) && list.length > 0,
    ) ||
    system?.history != null ||
    system?.settings != null
  );
}

/** Drop split geometry if its other draft was removed by Clear. */
export function retainLandingPlacements(
  placements: readonly JsonValue[],
  draftIds: ReadonlySet<string>,
): readonly JsonValue[] {
  return placements.flatMap((entry) => {
    const placement = object(entry);
    const ref = draft(placement?.ref);
    if (ref === null || typeof ref.id !== "string" || !draftIds.has(ref.id))
      return [];
    const appearance = object(placement?.placement);
    const split = object(appearance?.split);
    const removedPeer = [object(split?.left), object(split?.right)].some(
      (side) =>
        [draft(side?.ref), draft(side?.previousRef)].some(
          (candidate) =>
            candidate !== null &&
            typeof candidate.id === "string" &&
            !draftIds.has(candidate.id),
        ),
    );
    if (!removedPeer || appearance === null || placement === null)
      return [entry];
    const { split: _split, ...rest } = appearance;
    return [{ ...placement, placement: rest }];
  });
}

/** Split draft placements from the shared window layout before either is served. */
export function projectLandingLayout(value: JsonValue | null): {
  readonly layout: JsonValue | null;
  readonly placements: readonly JsonValue[];
  readonly hasDraft: boolean;
} {
  const layout = object(value);
  if (layout === null) return { layout: null, placements: [], hasDraft: false };
  const items = Array.isArray(layout.items) ? layout.items : null;
  const order = Array.isArray(layout.stripOrder) ? layout.stripOrder : null;
  const placements: JsonValue[] = [];
  const neutral: JsonValue[] = [];
  const history = Array.isArray(layout.activationHistory)
    ? layout.activationHistory
    : [];
  let hasDraft = history.some((ref) => draft(ref) !== null);
  let active = layout.activeItemId ?? null;
  if (typeof active === "string" && active.startsWith("tab:draft:")) {
    active = null;
    hasDraft = true;
  }
  for (const [index, value] of (items ?? order ?? []).entries()) {
    const item = object(value);
    if (item === null) continue;
    const left = object(item.left);
    const right = object(item.right);
    const refs =
      items === null
        ? [item]
        : item.kind === "split"
          ? [
              object(left?.ref ?? left?.previousRef),
              object(right?.ref ?? right?.previousRef),
            ]
          : [object(item.ref)];
    const drafts = refs.flatMap((ref) => {
      const result = draft(ref);
      return result === null ? [] : [result];
    });
    if (
      drafts.length > 0 ||
      draft(left?.previousRef) !== null ||
      draft(right?.previousRef) !== null
    )
      hasDraft = true;
    for (const ref of drafts) {
      const historyIndex = history.findIndex((entry) => {
        const candidate = draft(entry);
        return candidate !== null && candidate.id === ref.id;
      });
      placements.push({
        ref,
        index,
        ...(historyIndex < 0 ? {} : { historyIndex }),
        placement: item.kind === "split" ? { split: value } : {},
      });
    }
    if (items === null) {
      if (drafts.length === 0) neutral.push(value);
      continue;
    }
    if (item.kind === "tab" && drafts.length > 0) {
      if (active === item.id) active = null;
      continue;
    }
    if (item.kind === "split") {
      const safeSide = (side: JsonObject | null): JsonValue =>
        draft(side?.ref) !== null || draft(side?.previousRef) !== null
          ? { kind: "empty" }
          : (side ?? { kind: "empty" });
      const safeLeft = safeSide(left);
      const safeRight = safeSide(right);
      if (drafts.length > 0) {
        const survivorSide = [object(safeLeft), object(safeRight)].find(
          (side) => side !== null && side.kind !== "empty",
        );
        const survivor =
          survivorSide?.kind === "tab" ? object(survivorSide.ref) : null;
        if (
          survivor !== null &&
          typeof survivor.kind === "string" &&
          typeof survivor.id === "string"
        ) {
          const id = `tab:${survivor.kind}:${survivor.id}`;
          neutral.push({ kind: "tab", id, ref: survivor });
          if (active === item.id) active = id;
        } else if (survivorSide?.kind === "unavailable") {
          neutral.push({ ...item, left: safeLeft, right: safeRight });
        } else if (active === item.id) active = null;
        continue;
      }
      neutral.push({ ...item, left: safeLeft, right: safeRight });
    } else neutral.push(value);
  }
  return {
    layout: {
      ...layout,
      ...(items === null
        ? {
            stripOrder: neutral,
            ...(layout.activeItemId === undefined
              ? {}
              : { activeItemId: active }),
          }
        : {
            items: neutral,
            activeItemId: active,
            ...(order === null
              ? {}
              : { stripOrder: order.filter((ref) => draft(ref) === null) }),
          }),
      activationHistory: history.filter((ref) => draft(ref) === null),
    },
    placements,
    hasDraft,
  };
}
