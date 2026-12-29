import type { ReactNode } from "react";
import { ArtifactExpansion } from "@/components/artifacts/artifact-expansion";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { ArtifactPagesFrame } from "./artifact-pages-frame";

const noop = (): void => undefined;

/** A read-only served artifact: a frame and nothing beside it to raise with it. */
export function HtmlArtifactFrame(props: {
  readonly source: Extract<SandboxSource, { kind: "artifact" }>;
  readonly title: string;
  readonly toolbarControls?: ReactNode;
  readonly menuItems?: ReactNode;
  readonly versionItem?: ReactNode;
  readonly keepPlaceFor?: string;
  readonly openingNotice?: ReactNode;
}) {
  return (
    <ArtifactExpansion title={props.title} commentsInline>
      <ArtifactPagesFrame
        source={props.source}
        title={props.title}
        className="h-full w-full"
        height={null}
        commenting={false}
        onCommentPage={null}
        onSize={noop}
        onStatus={noop}
        onBridge={null}
        onTextSelection={null}
        onFrame={null}
        overlay={null}
        sourceEquivalent={undefined}
        toolbarControls={props.toolbarControls}
        menuItems={props.menuItems}
        versionItem={props.versionItem}
        openingNotice={props.openingNotice}
        keepPlaceFor={props.keepPlaceFor}
      />
    </ArtifactExpansion>
  );
}
