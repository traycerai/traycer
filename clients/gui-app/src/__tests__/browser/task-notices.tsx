import { toast } from "sonner";
import { NotificationToastTitle } from "@/components/notifications/notification-toast-title";

window.addEventListener("task-notices", () => {
  for (const [title, body] of [
    ["Project notes / Outline", "The revised outline is ready."],
    ["Website / Design", "The new layout is ready for review."],
    ["Travel plans / Research", "I found three hotels near the station."],
  ] as const) {
    toast(
      <NotificationToastTitle
        title={title}
        body={body}
        onOpen={() => toast.dismiss(title)}
      />,
      { id: title, duration: Infinity },
    );
  }
});
