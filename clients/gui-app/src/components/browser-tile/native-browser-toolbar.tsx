import { useLayoutEffect, useRef, useState } from "react";
import {
  BrowserTileToolbar,
  type BrowserPictureInPictureControl,
} from "@/components/epic-canvas/renderers/browser-tile-toolbar";
import type { TileController } from "@/components/epic-canvas/renderers/tile-controller";
import "./native-browser-toolbar.css";

export function NativeBrowserToolbar(props: {
  readonly controller: TileController;
  readonly pictureInPicture: BrowserPictureInPictureControl;
  readonly loading: boolean;
}) {
  const tools = useRef<HTMLDivElement>(null);
  const [addressFolded, setAddressFolded] = useState(false);

  useLayoutEffect(() => {
    const row = tools.current;
    if (!row) return;
    const measure = () => {
      setAddressFolded(
        getComputedStyle(row).getPropertyValue("--fold-address") === "1",
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="@container/native-tools min-w-0 border-b border-border [anchor-scope:--browser-tools] [&>div]:border-b-0">
      <BrowserTileToolbar
        rowRef={tools}
        addressFolded={addressFolded}
        controller={props.controller}
        loading={props.loading}
        pictureInPicture={props.pictureInPicture}
      />
    </div>
  );
}
