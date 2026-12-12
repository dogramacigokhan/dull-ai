import { Navigate, useLocation, useParams } from "react-router";
import { TaskChat } from "@/features/run";
import { DESKTOP, useMediaQuery } from "@/lib/useMediaQuery";
import { DULL_ID, parseAgentId, taskChatPath } from "./model";
import { Thread } from "./Thread";

/** /messages/:agentId: one agent's chat, a coordinator's = its task chat (a new agent = a fresh screen: scroll, refs). */
export function ThreadPage() {
  const { agentId = "" } = useParams();
  const ref = parseAgentId(agentId);
  return ref?.kind === "coordinator" ? (
    <TaskChat key={agentId} taskId={ref.taskId} />
  ) : (
    <Thread key={agentId} agentId={agentId} />
  );
}

/** /messages: the Dull agent's thread beside the list on desktop (as in the mock); the list alone on phones. */
export function MessagesHome() {
  const desktop = useMediaQuery(DESKTOP);
  return desktop ? <Thread key={DULL_ID} agentId={DULL_ID} /> : null;
}

/** /tasks/:id (old, notification and copied links): the task chat, its query kept. */
export function TaskRedirect() {
  const { id = "" } = useParams();
  const { search } = useLocation();
  return <Navigate replace to={{ pathname: taskChatPath(id), search }} />;
}
