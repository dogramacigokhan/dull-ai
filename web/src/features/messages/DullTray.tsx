import type { PendingRequest } from "@shared/types";
import { REQUEST_KIND } from "@/components/labels";
import { TrayAnnounce, TrayShell } from "@/components/NeedsTray";
import { ApprovalBody } from "@/components/NeedsYouCard";
import { useTrayState } from "@/components/useTrayState";
import { useDullRespond } from "./api";

/**
 * The Dull agent's thread dock: its open approval cards (AgentInfo.pending: new commands its save_routine / add_tool /
 * update_tool / set_project_check would make the server run; ApprovalBody shows the request's `approval`, commands
 * first) in the Needs-you tray, oldest first, with Approve / Deny. They don't block it: it works on meanwhile and hears
 * the answer as a message.
 */
export function DullTray({ requests, now }: { requests: readonly PendingRequest[]; now: Date }) {
  const { index, ...tray } = useTrayState(requests.map((r) => r.id));
  const respond = useDullRespond();
  const request = requests[index];
  return (
    <>
      <TrayAnnounce kinds={requests.map((r) => REQUEST_KIND[r.kind])} />
      {request && (
        <TrayShell
          key={request.id}
          head={{ kind: REQUEST_KIND[request.kind], tone: "amber", icon: null, createdAt: request.createdAt }}
          now={now}
          summary={request.title}
          {...tray}
        >
          <ApprovalBody
            request={request}
            busy={respond.isPending}
            onAllow={() => respond.mutate({ requestId: request.id, decision: "allow" })}
            onDeny={() => respond.mutate({ requestId: request.id, decision: "deny" })}
          />
        </TrayShell>
      )}
    </>
  );
}
