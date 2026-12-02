import type { GuiAgentModelOption } from "@traycer/protocol/host/index";

export function isClaudeDefaultModel(
  harnessId: GuiAgentModelOption["harnessId"],
  modelSlug: string,
): boolean {
  return harnessId === "claude" && modelSlug === "default";
}

export function modelLabelForDisplay(
  model: Pick<GuiAgentModelOption, "harnessId" | "slug" | "label">,
): string {
  return isClaudeDefaultModel(model.harnessId, model.slug)
    ? "Default"
    : model.label;
}
