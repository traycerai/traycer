import { createRoot } from "react-dom/client";
import type { MoveReview } from "@/components/settings/move/one-plan/move-review-model";
import {
  OnePlanMoveDialogFrame,
  OnePlanMoveReviewView,
} from "@/components/settings/move/one-plan/one-plan-move-review";
import "@/lib/theme-applier";
import "@/index.css";

const review: MoveReview = {
  title: "Move Studio to Personal",
  subtitle: null,
  sections: [
    {
      kind: "replaced",
      heading: "Replaced by Personal",
      description:
        "These host settings will be replaced by Personal's values after the move.",
      rows: Array.from({ length: 24 }, (_, index) => ({
        id: String(index),
        label: `Tool ${String(index + 1)}`,
        before: `/opt/company/custom-toolchains/nested/directory/bin/tool-${String(index + 1)}`,
        beforeDetail: "1.4.2",
        after: "Managed",
        afterDetail: null,
      })),
    },
  ],
  footer: "Studio will restart once.",
  confirmLabel: "Move to Personal",
};

const root = document.querySelector("#root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(
  <OnePlanMoveDialogFrame onClose={() => undefined}>
    <OnePlanMoveReviewView
      review={review}
      destination={{ kind: "personal" }}
      staleNotice={false}
      confirmPending={false}
      confirmDisabled={false}
      confirmError={null}
      extraContent={null}
      footerWarning={null}
      onBack={null}
      onClose={() => undefined}
      onConfirm={() => undefined}
    />
  </OnePlanMoveDialogFrame>,
);
