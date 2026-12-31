import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

/** Undoes what an effect started, or `undefined` when nothing needs undoing. */
type Undo = (() => void) | undefined;
type Start = () => Undo;

/**
 * Whether a kept surface is on screen, for effects and event handlers. A
 * component that reads it is not drawn when its task leaves or returns.
 */
export interface SurfacePresence {
  readonly isOnScreen: () => boolean;
  /**
   * Runs `start` for as long as the surface is on screen, and its undo each
   * time the surface leaves: the body of an effect that would otherwise be
   * guarded by a value drawn with the surface. Returns the effect's clean-up.
   */
  readonly during: (start: Start) => () => void;
  /** The reverse of `during`: `start` runs once the surface has left. */
  readonly whileAway: (start: Start) => () => void;
}

/** `reader` is one `useSurfacePresence`, by any object that is its own. */
interface ProvidedSurfacePresence {
  readonly isOnScreen: () => boolean;
  readonly during: (reader: object, start: Start) => () => void;
  readonly whileAway: (reader: object, start: Start) => () => void;
}

interface SurfacePresenceControl extends ProvidedSurfacePresence {
  readonly setOnScreen: (onScreen: boolean) => void;
  readonly enter: () => void;
  readonly leave: () => void;
  readonly settleAway: () => void;
}

interface Member {
  readonly place: number;
  readonly start: Start;
  started: boolean;
  undo: Undo;
}

function createSurfacePresence(): SurfacePresenceControl {
  const present = new Set<Member>();
  const away = new Set<Member>();
  // Where each reader first joined. One whose effect runs again joins anew and
  // keeps its place, so a return starts them in the order effects first ran. A
  // reader that the return itself draws comes before them, where React runs it.
  const places = new WeakMap<object, number>();
  let nextPlace = 0;
  let onScreen = false;
  let isAway = false;
  const placeOf = (reader: object): number => {
    const known = places.get(reader);
    if (known !== undefined) return known;
    const place = nextPlace;
    nextPlace += 1;
    places.set(reader, place);
    return place;
  };
  const run = (member: Member): void => {
    if (member.started) return;
    member.started = true;
    member.undo = member.start();
  };
  const stop = (member: Member): void => {
    const undo = member.undo;
    member.started = false;
    member.undo = undefined;
    undo?.();
  };
  const join = (
    members: Set<Member>,
    reader: object,
    start: Start,
    now: boolean,
  ): (() => void) => {
    const member: Member = {
      place: placeOf(reader),
      start,
      started: false,
      undo: undefined,
    };
    members.add(member);
    if (now) run(member);
    return () => {
      members.delete(member);
      stop(member);
    };
  };
  // Over a copy: a start can add or remove members.
  const startAll = (members: Set<Member>): void => {
    for (const member of [...members].sort((a, b) => a.place - b.place)) {
      if (members.has(member)) run(member);
    }
  };
  const stopAll = (members: Set<Member>): void => {
    for (const member of [...members]) stop(member);
  };
  return {
    isOnScreen: () => onScreen,
    during: (reader, start) => join(present, reader, start, onScreen),
    whileAway: (reader, start) =>
      join(away, reader, start, isAway && !onScreen),
    setOnScreen: (next) => {
      onScreen = next;
    },
    enter: () => {
      isAway = false;
      stopAll(away);
      startAll(present);
    },
    leave: () => {
      stopAll(present);
    },
    settleAway: () => {
      if (isAway) return;
      isAway = true;
      startAll(away);
    },
  };
}

const ALWAYS_PRESENT: SurfacePresence = {
  isOnScreen: () => true,
  during: (start) => start() ?? (() => undefined),
  whileAway: () => () => undefined,
};

const NEVER_PRESENT: SurfacePresence = {
  isOnScreen: () => false,
  during: () => () => undefined,
  whileAway: (start) => start() ?? (() => undefined),
};

/** `null` outside a surface that stays mounted behind the screen. */
export const SurfacePresenceContext =
  createContext<ProvidedSurfacePresence | null>(null);

/**
 * The presence of the surrounding surface while `active`, and one that never
 * comes on screen while not. Its identity changes with `active` alone.
 */
export function useSurfacePresence(active: boolean): SurfacePresence {
  const surface = use(SurfacePresenceContext);
  const reader = useRef(null);
  return useMemo(() => {
    if (!active) return NEVER_PRESENT;
    if (surface === null) return ALWAYS_PRESENT;
    return {
      isOnScreen: surface.isOnScreen,
      during: (start) => surface.during(reader, start),
      whileAway: (start) => surface.whileAway(reader, start),
    };
  }, [active, surface]);
}

/** What `SurfacePresenceContext` provides, driven by `onScreen`. */
export function useProvidedSurfacePresence(
  onScreen: boolean,
): ProvidedSurfacePresence {
  const [presence] = useState(createSurfacePresence);
  // Before any key or press can arrive in the frame that shows the surface.
  useLayoutEffect(() => {
    presence.setOnScreen(onScreen);
  }, [onScreen, presence]);
  // Leaving is this effect's clean-up: React runs every clean-up of a commit
  // before any new effect, so the surface that leaves lets go of a shared
  // slot before the one that arrives takes it. Being away starts in the effect
  // itself, which a surface that is taken down never reaches.
  useEffect(() => {
    if (!onScreen) {
      presence.settleAway();
      return;
    }
    presence.enter();
    return () => presence.leave();
  }, [onScreen, presence]);
  return presence;
}
