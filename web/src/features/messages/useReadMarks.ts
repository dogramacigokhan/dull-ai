import { useEffect, useSyncExternalStore } from "react";
import { useMarkRead } from "./api";

function useDocumentVisible() {
  return useSyncExternalStore(
    (onChange) => {
      document.addEventListener("visibilitychange", onChange);
      return () => document.removeEventListener("visibilitychange", onChange);
    },
    () => document.visibilityState === "visible",
    () => true,
  );
}

/** Read marks: on open, and for every new unread row while the conversation is open and the page visible. */
export function useReadMarks(agentId: string, unread: number) {
  const visible = useDocumentVisible();
  const { mutate: markRead } = useMarkRead();
  useEffect(() => {
    if (unread > 0 && visible) markRead(agentId);
  }, [agentId, unread, visible, markRead]);
}
