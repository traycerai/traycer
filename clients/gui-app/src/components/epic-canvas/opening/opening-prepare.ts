import { prepareReviewOpening } from "../renderers/review-opening-prepare";
import { prepareChatOpening } from "../renderers/chat-opening-prepare";
import { prepareFrameOpening } from "../renderers/frame-opening-prepare";
import { prepareMachineOpening } from "../renderers/machine-opening-prepare";
import { prepareRecordOpening } from "../renderers/record-opening-prepare";
import type { PanePreparation } from "./selected-pane";

export function prepareSelectedPane(props: PanePreparation) {
  const { node } = props;
  switch (node.type) {
    case "chat":
      return prepareChatOpening({ ...props, node });
    case "published-chat":
      return;
    case "browser-session":
    case "simulator":
      return prepareFrameOpening({ ...props, node });
    case "git-diff":
    case "pr-detail":
    case "pr-diff":
      return prepareReviewOpening({ ...props, node });
    case "workspace-file":
    case "snapshot-diff":
    case "terminal":
    case "managed-command-output":
      return prepareMachineOpening({ ...props, node });
    default:
      return prepareRecordOpening(props);
  }
}
