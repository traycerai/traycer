import { grantedRole } from "@traycer/protocol/common/permission-role";
import { useEffect, useRef } from "react";
import { toast } from "../../shell/toast";
import type { TaskLive } from "../live";

/** Says when the person's role on the open task changes. Draws nothing. */
export function RoleNotice({ live }: { live: TaskLive }) {
  const role = grantedRole(live.role);
  const last = useRef(role);
  useEffect(() => {
    if (role === null || role === last.current) return;
    const known = last.current !== null;
    last.current = role;
    if (known)
      toast({
        message: `Your role on this task is now ${role === "owner" ? "Owner" : "Editor"}.`,
      });
  }, [role]);
  return null;
}
