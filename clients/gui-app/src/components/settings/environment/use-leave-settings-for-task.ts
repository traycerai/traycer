import { useNavigate, useRouter } from "@tanstack/react-router";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { activateTabIntent, openEpicTabIntent } from "@/lib/tab-navigation";

/** Closes Settings and shows a task. `onMissed` runs when the task didn't open. */
export function useLeaveSettingsForTask(): (
  taskId: string,
  onMissed: () => void,
) => void {
  const navigate = useNavigate();
  const router = useRouter();
  return (taskId, onMissed) => {
    closeSystemOverlay();
    activateTabIntent(
      async (options) => {
        try {
          await navigate(options);
          const match = router.state.matches.at(-1);
          if (
            match?.routeId !== "/epics/$epicId/$tabId" ||
            match.params.epicId !== taskId ||
            match.status !== "success"
          )
            onMissed();
        } catch (error) {
          onMissed();
          throw error;
        }
      },
      openEpicTabIntent({ epicId: taskId, focus: undefined }),
      { onRejected: onMissed },
    );
  };
}
