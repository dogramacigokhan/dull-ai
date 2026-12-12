import { useSearchParams, type To } from "react-router";

/** Where a task tile or row links to open its panel on the same page (pair it with `preventScrollReset`). */
export const taskPanelTo = (taskId: string): To => ({ search: `?task=${encodeURIComponent(taskId)}` });

/** The page's open task panel (`?task=<id>`) and how to close it: drop the param, keep the history and the scroll. */
export function useTaskParam() {
  const [params, setParams] = useSearchParams();
  const close = () =>
    setParams(
      (p) => {
        p.delete("task");
        return p;
      },
      { replace: true, preventScrollReset: true },
    );
  return { taskId: params.get("task"), close };
}
