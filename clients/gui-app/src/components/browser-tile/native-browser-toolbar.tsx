import { useLayoutEffect, useRef, useState } from "react";
import {
  BrowserTileToolbar,
  type BrowserPictureInPictureControl,
} from "@/components/epic-canvas/renderers/browser-tile-toolbar";
import type { TileController } from "@/components/epic-canvas/renderers/tile-controller";
import { BrowserReleaseButton } from "./browser-viewport-frame";
import "./native-browser-toolbar.css";

export function NativeBrowserToolbar(props: {
  readonly controller: TileController;
  readonly pictureInPicture: BrowserPictureInPictureControl;
  readonly loading: boolean;
  readonly canRelease: boolean;
  readonly onRelease: () => void;
}) {
  const toolbar = useRef<HTMLDivElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  const [addressFolded, setAddressFolded] = useState(false);
  const [releaseFolded, setReleaseFolded] = useState(false);

  useLayoutEffect(() => {
    const container = toolbar.current;
    const row = tools.current;
    if (!container || !row) return;
    // The menu portal cannot see either container query. Watch both widths
    // because hiding Release can exactly offset the outer resize.
    const measure = () => {
      const style = getComputedStyle(row);
      setAddressFolded(style.getPropertyValue("--fold-address") === "1");
      setReleaseFolded(style.getPropertyValue("--fold-release") === "1");
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    observer.observe(row);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={toolbar}
      className="@container/native-browser flex min-w-0 items-center border-b border-border [anchor-scope:--browser-tools]"
    >
      <div className="@container/native-tools min-w-0 flex-1 [anchor-name:--browser-tools] [&>div]:border-b-0">
        <BrowserTileToolbar
          rowRef={tools}
          nativeFold={{
            address: addressFolded,
            release: releaseFolded && props.canRelease ? props.onRelease : null,
          }}
          controller={props.controller}
          loading={props.loading}
          pictureInPicture={props.pictureInPicture}
        />
      </div>
      <BrowserReleaseButton
        shown={props.canRelease}
        onRelease={props.onRelease}
      />
    </div>
  );
}
