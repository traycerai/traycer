/**
 * The page-side probe of `src/__tests__/browser/chat-pane-file-drop.tsx`. One
 * ambient declaration, so specs driving that fixture never re-declare
 * `window.__paneDrop` with different shapes.
 */
interface PaneDropProbe {
  readonly ready: boolean;
  readonly open: () => void;
  readonly setPaneHidden: (hidden: boolean) => void;
  readonly setSkin: (skin: boolean) => void;
  readonly neighbourDrops: () => number;
}

interface Window {
  __paneDrop?: PaneDropProbe;
}
