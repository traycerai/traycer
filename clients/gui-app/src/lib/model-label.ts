import type { GuiAgentModelOption } from "@traycer/protocol/host/index";
import { isClaudeDefaultModel } from "@traycer/protocol/host/agent/gui/model-slug-resolution";

export function modelLabelForDisplay(
  model: Pick<GuiAgentModelOption, "harnessId" | "slug" | "label">,
): string {
  return isClaudeDefaultModel(model.harnessId, model.slug)
    ? "Default"
    : model.label;
}
