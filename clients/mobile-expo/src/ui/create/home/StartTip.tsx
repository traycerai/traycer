import { useEffect } from "react";
import { StyleSheet } from "react-native";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  FirstRunTip,
  learnFirstRunStep,
  type FirstRunStep,
} from "../../onboarding/FirstRunTip";
import { useDrawerData } from "../../shell/drawer-data";

type StartStep = Extract<FirstRunStep, "folder" | "workspace" | "prompt">;

/** The step a person with no tasks is taught next, or null. */
function useStartStep(draftId: string, hasFolder: boolean): StartStep | null {
  const learned = useFirstTaskGuideStore((state) => state.acknowledgedHints);
  const { status, tasks } = useDrawerData();
  const typed = useLandingDraftStore((state) => {
    const row = state.drafts.find((draft) => draft.id === draftId);
    return row !== undefined && !isEmptyLandingDraftContent(row.content);
  });
  useEffect(() => {
    if (typed) learnFirstRunStep("prompt");
  }, [typed]);
  if (status === "loading" || (status === "ready" && tasks.length > 0))
    return null;
  if (!hasFolder) return "folder";
  return learned.has("workspace") ? "prompt" : "workspace";
}

/**
 * The tip for the control it sits against: the message field below it, or the
 * folder chip above it. Mount it only while the guide is on.
 */
export function StartTip({
  target,
  draftId,
  hasFolder,
  arrow,
  onAction,
}: {
  target: "message" | "folder";
  draftId: string;
  hasFolder: boolean;
  arrow: number;
  onAction: () => void;
}) {
  const step = useStartStep(draftId, hasFolder);
  if (step === null || (step === "prompt") !== (target === "message"))
    return null;
  return (
    <FirstRunTip
      step={step}
      points={step === "prompt" ? "down" : "up"}
      arrow={arrow}
      onAction={onAction}
      style={step === "prompt" ? styles.over : styles.under}
    />
  );
}

const styles = StyleSheet.create({
  over: { position: "absolute", bottom: 12, left: 0, zIndex: 1 },
  under: { marginTop: 12 },
});
