import type { ProviderId } from "@/components/home/data/landing-options";
import { useCallback, useEffect, useReducer } from "react";

const EMPTY_PROFILES: ReadonlyMap<ProviderId, string | null> = new Map();

interface HarnessModelPickerState {
  readonly open: boolean;
  readonly query: string;
  readonly activeProviderId: ProviderId;
  /** Routing choices live only for this opening on this computer. */
  readonly hostId: string | null;
  readonly browsedProfiles: ReadonlyMap<ProviderId, string | null>;
  readonly activeRowId: string;
  readonly hoveredRowId: string;
  readonly openVersion: number;
}

type HarnessModelPickerStateAction =
  | {
      readonly type: "setOpen";
      readonly open: boolean;
      readonly selectedProviderId: ProviderId;
      readonly hostId: string | null;
    }
  | { readonly type: "closeOnly" }
  | { readonly type: "closeForDisabled" }
  | { readonly type: "setQuery"; readonly query: string }
  | {
      readonly type: "setActiveRailEntry";
      readonly hostId: string | null;
      readonly providerId: ProviderId;
      readonly profileId: string | null | undefined;
    }
  | { readonly type: "setActiveRowId"; readonly rowId: string }
  | { readonly type: "setHoveredRowId"; readonly rowId: string };

interface HarnessModelPickerStateController extends HarnessModelPickerState {
  readonly visibleOpen: boolean;
  readonly handleOpenChange: (next: boolean) => void;
  readonly handleQueryChange: (next: string) => void;
  readonly setActiveRailEntry: (
    providerId: ProviderId,
    profileId: string | null | undefined,
  ) => void;
  readonly setActiveRowId: (rowId: string) => void;
  readonly setHoveredRowId: (rowId: string) => void;
  readonly closeOnly: () => void;
}

export function useHarnessModelPickerState(
  selectedProviderId: ProviderId,
  hostId: string | null,
  disabled: boolean,
): HarnessModelPickerStateController {
  const [state, dispatch] = useReducer(
    harnessModelPickerStateReducer,
    { selectedProviderId, hostId },
    initialHarnessModelPickerState,
  );

  useEffect(() => {
    if (disabled && state.open) {
      dispatch({ type: "closeForDisabled" });
    }
  }, [disabled, state.open]);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (disabled) {
        dispatch({ type: "closeForDisabled" });
        return;
      }
      dispatch({
        type: "setOpen",
        open: next,
        selectedProviderId,
        hostId,
      });
    },
    [disabled, selectedProviderId, hostId],
  );
  const handleQueryChange = useCallback((next: string) => {
    dispatch({ type: "setQuery", query: next });
  }, []);
  const setActiveRailEntry = useCallback(
    (providerId: ProviderId, profileId: string | null | undefined) => {
      dispatch({ type: "setActiveRailEntry", providerId, profileId, hostId });
    },
    [hostId],
  );
  const setActiveRowId = useCallback((rowId: string) => {
    dispatch({ type: "setActiveRowId", rowId });
  }, []);
  const setHoveredRowId = useCallback((rowId: string) => {
    dispatch({ type: "setHoveredRowId", rowId });
  }, []);
  const closeOnly = useCallback(() => {
    dispatch({ type: "closeOnly" });
  }, []);

  return {
    ...state,
    browsedProfiles:
      state.hostId === hostId ? state.browsedProfiles : EMPTY_PROFILES,
    visibleOpen: state.open && !disabled,
    handleOpenChange,
    handleQueryChange,
    setActiveRailEntry,
    setActiveRowId,
    setHoveredRowId,
    closeOnly,
  };
}

function initialHarnessModelPickerState(seed: {
  selectedProviderId: ProviderId;
  hostId: string | null;
}): HarnessModelPickerState {
  return {
    open: false,
    query: "",
    activeProviderId: seed.selectedProviderId,
    hostId: seed.hostId,
    browsedProfiles: new Map(),
    activeRowId: "",
    hoveredRowId: "",
    openVersion: 0,
  };
}

function harnessModelPickerStateReducer(
  state: HarnessModelPickerState,
  action: HarnessModelPickerStateAction,
): HarnessModelPickerState {
  switch (action.type) {
    case "setOpen":
      if (action.open) {
        return {
          ...state,
          open: true,
          openVersion: state.openVersion + 1,
          query: "",
          activeProviderId: action.selectedProviderId,
          hostId: action.hostId,
          browsedProfiles: new Map(),
          hoveredRowId: "",
          activeRowId: "",
        };
      }
      return {
        ...state,
        open: false,
        hoveredRowId: "",
        activeRowId: "",
      };
    case "closeOnly":
      return { ...state, open: false };
    case "closeForDisabled":
      return {
        ...state,
        open: false,
        hoveredRowId: "",
        activeRowId: "",
      };
    case "setQuery":
      return {
        ...state,
        query: action.query,
        activeRowId: "",
      };
    case "setActiveRailEntry": {
      const browsedProfiles = new Map(
        state.hostId === action.hostId ? state.browsedProfiles : undefined,
      );
      if (action.profileId === undefined)
        browsedProfiles.delete(action.providerId);
      else browsedProfiles.set(action.providerId, action.profileId);
      return {
        ...state,
        activeProviderId: action.providerId,
        hostId: action.hostId,
        browsedProfiles,
      };
    }
    case "setActiveRowId":
      return { ...state, activeRowId: action.rowId };
    case "setHoveredRowId":
      return { ...state, hoveredRowId: action.rowId };
    default: {
      const _exhaustive: never = action;
      return _exhaustive;
    }
  }
}
