/**
 * The page-side probe of `src/__tests__/browser/courier-old-chat-eye.tsx`. One
 * ambient declaration, so the specs that drive that fixture never re-declare
 * the same `Window` member with different shapes.
 */
interface Window {
  __eyeProbe?: {
    readonly ready: boolean;
    readonly finishResume: () => void;
    readonly resumeCounts: () => {
      snapshots: number;
      resnapshots: number;
      resumed: number;
    };
    readonly finishIndex: () => void;
    readonly sendGap: () => void;
    readonly reads: readonly number[][];
    readonly indexPending: () => boolean;
    readonly gapPending: () => boolean;
    readonly answer: () => void;
    readonly sendText: () => void;
    readonly restoreComputer: () => void;
    readonly saveDraft: (
      draft: string | import("@traycer/protocol/common/registry").JsonContent,
    ) => void;
    readonly refuse: () => void;
    readonly sent: () => readonly string[];
    readonly setWorking: (turnId: string | null) => void;
    readonly hostRecordsSend: (text: string) => void;
    readonly settleHistory: (
      state: "new" | "unfolded" | "folded" | "none",
      reconnect: boolean,
    ) => void;
    readonly setDefaultDetailed: (value: boolean) => void;
    readonly jumpEnd: () => void;
    readonly jumpTo: (messageId: string) => void;
    readonly chooseView: (detailed: boolean) => void;
    readonly beginLayoutSession: () => void;
    readonly endLayoutSession: () => void;
    readonly setTileHidden: (hidden: boolean) => void;
    readonly openFind: () => void;
    readonly closeFind: () => void;
    readonly setMinimapSide: (side: "left" | "right") => void;
    readonly insertLineAbove: () => void;
  };
}
