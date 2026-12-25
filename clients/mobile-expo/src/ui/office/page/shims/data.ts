import { useMemo } from "react";
import { create } from "zustand";
import type {
  CommGraphTileCamera,
  CommGraphTileViewState,
} from "@/stores/epics/canvas/types";
import { isNeutralCamera } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import type { OfficeViewId } from "@/lib/comm-graph/office/office-types";
import { useValue } from "../../../tools/page/host";
import { facts, log, options, post } from "../facts";
import { look } from "../look";

export function useCommGraphAgents() {
  const { agents } = useValue(facts);
  return useMemo(
    () => ({
      nodes: agents,
      hostIds: [],
      agentIds: new Set(agents.map((agent) => agent.id)),
    }),
    [agents],
  );
}

export const useCommGraphSnapshot = () => useValue(log);
export const useEpicSessionHostId = () => null;

/** Every member of the open task's tile, kept in the page it is drawn in. */
interface TileState {
  readonly view: CommGraphTileViewState;
  readonly updateCommGraphTileViewInTab: (
    tab: string,
    tile: string,
    view: CommGraphTileViewState,
  ) => void;
  readonly updateCommGraphTileCameraInTab: (
    tab: string,
    tile: string,
    camera: CommGraphTileCamera,
  ) => void;
  readonly updateCommGraphTileOfficeCameraInTab: (
    tab: string,
    tile: string,
    camera: CommGraphTileCamera,
    office: OfficeViewId,
  ) => void;
}

export const useEpicCanvasStore = create<TileState>((set) => ({
  view: options.view,
  updateCommGraphTileViewInTab: (_tab, _tile, view) => set({ view }),
  updateCommGraphTileCameraInTab: (_tab, _tile, camera) =>
    set(({ view }) => ({ view: { ...view, ...camera } })),
  updateCommGraphTileOfficeCameraInTab: (_tab, _tile, camera, office) =>
    set(({ view }) => ({
      view: {
        ...view,
        officeCamera: isNeutralCamera(camera) ? null : camera,
        officeCameraView: office,
      },
    })),
}));
useEpicCanvasStore.subscribe(({ view }) => post({ type: "view", view }));

const settings = { agentOfficeDefaultView: options.defaultOffice };
export const useSettingsStore = <T>(pick: (state: typeof settings) => T): T =>
  pick(settings);

/** Every way out of the page is on the sheets the app draws over it. */
const jump = {
  canOpenAgentForEvent: () => false,
  canJump: () => false,
  jump: () => undefined,
  canJumpToSender: () => false,
  jumpToSender: () => undefined,
  canJumpToCreated: () => false,
  jumpToCreated: () => undefined,
  openAgent: () => undefined,
};
export const useCommGraphJump = () => jump;

export function useEpicAgentActivityTiers() {
  const { activity } = useValue(facts);
  return useMemo(() => new Map(Object.entries(activity)), [activity]);
}
export const useEpicNodeHostId = (id: string) =>
  useValue(facts).agents.find((agent) => agent.id === id)?.hostId ?? null;
export const useEpicNodeOwnerKind = () => "user";
export const useRegisteredEpicTitle = () => null;
export const openOrFocusEpicIntent = () => null;
export const navigateToTabIntent = () => undefined;

const REACHABLE = { status: "reachable", hostLabel: "" };
export const useHostReachability = () => REACHABLE;

export function useHostDirectoryList() {
  const { hostNames } = useValue(facts);
  return useMemo(
    () => ({
      data: Object.entries(hostNames).map(([hostId, label]) => ({
        hostId,
        label,
      })),
    }),
    [hostNames],
  );
}

/** The app reads the notices, so only the answer is needed here. */
export const useNotificationIndicatorsSelector = () => useValue(facts).flags;
export const useAppLocalNotificationsStore = () => [];
export const selectUnreadLocalFailures = () => null;
export const notificationIndicatorStateOf = () => null;
export const attentionTone = () => null;
export const officeFlagKind = () => null;

export function useResolvedTheme() {
  return { resolvedTheme: useValue(look).dark ? "dark" : "light" };
}
export const useThemeRevision = () => useValue(look).revision;

/** Only names the marks on the playback bar, which a finger does not hover. */
export const markdownToPlainText = (text: string) => text;
