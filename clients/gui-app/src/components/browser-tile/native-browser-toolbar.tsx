import {
  BrowserTileToolbar,
  type BrowserPictureInPictureControl,
} from "@/components/epic-canvas/renderers/browser-tile-toolbar";
import type { TileController } from "@/components/epic-canvas/renderers/tile-controller";
import { BrowserReleaseButton } from "./browser-viewport-frame";

export function NativeBrowserToolbar(props: {
  readonly controller: TileController;
  readonly pictureInPicture: BrowserPictureInPictureControl;
  readonly loading: boolean;
  readonly canRelease: boolean;
  readonly onRelease: () => void;
}) {
  return (
    <div className="@container/native-browser flex min-w-0 items-center border-b border-border">
      <div className="@container/native-tools min-w-0 flex-1 [&>div]:border-b-0">
        <BrowserTileToolbar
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
