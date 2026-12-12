import type { PendingRequest, Task } from "@shared/types";
import { useState, type ReactNode } from "react";
import { useRespond } from "@/lib/taskActions";
import { ResponsivePanel } from "../ResponsivePanel";
import { TaskTitle } from "../TaskTitle";
import { Button } from "../ui/button";
import { buildAnswer, canSend, nextUnanswered, setReply } from "./model";
import { QuestionFooter, QuestionForm, QuestionRows } from "./QuestionForm";
import { RelatedLine } from "./RelatedQuestions";
import { useLiveRelated } from "./useLiveRelated";
import type { QuestionDraftState } from "./useQuestionDraft";

/**
 * A question request in a needs-you card (dashboard) or a chat's tray: a line on related tasks' questions
 * (RelatedLine), one row per question and Answer; both
 * open the question form in a ResponsivePanel (drawer on phones, modal on desktop) with Send in its footer. The host
 * owns the draft (useQuestionDraft, kept per request across reloads); this owns the open question and the reply toggle.
 * Tapping an option only selects it: Send sends, so a note can go with it. Results arrive by SSE (the card goes).
 */
export function QuestionRequest({
  task,
  request,
  draft: { draft, update, forget },
  panelSub,
  tray,
}: {
  task: Task;
  request: PendingRequest;
  draft: QuestionDraftState;
  /** The panel's line under the task title: project · asking agent. */
  panelSub?: ReactNode;
  /** The docked tray: one line per question (the dashboard's rows wrap). */
  tray?: boolean;
}) {
  const questions = request.questions ?? [];
  const related = useLiveRelated(request.related);
  const [open, setOpen] = useState(() => Math.max(0, nextUnanswered(questions, draft)));
  const [replyToggled, setReplyToggled] = useState(false);
  const [panel, setPanel] = useState(false);
  const respond = useRespond(task.id);
  const replyOpen = questions.length === 0 || replyToggled || draft.reply !== "";
  // stays busy after a success until SSE removes the card, so it can't be sent twice
  const busy = respond.isPending || respond.isSuccess;

  const send = () => {
    if (busy || !canSend(questions, draft)) return;
    respond.mutateAsync({ requestId: request.id, ...buildAnswer(questions, draft) }).then(
      () => {
        forget();
        setPanel(false);
      },
      () => {}, // the mutation cache toasts the error; the draft stays for another try
    );
  };

  const openAt = (index: number) => {
    setOpen(index);
    setPanel(true);
  };
  return (
    <>
      {related[0] && <RelatedLine first={related[0]} more={related.length - 1} />}
      <QuestionRows request={request} draft={draft} onOpen={openAt} wrap={!tray} />
      <div className="mt-auto flex gap-2 [&>*]:flex-1 lg:[&>*]:min-w-[120px] lg:[&>*]:flex-none">
        <Button
          size="sm"
          variant="primary"
          onClick={() => openAt(Math.max(0, nextUnanswered(questions, draft)))}
        >
          Answer
        </Button>
      </div>
      <ResponsivePanel
        open={panel}
        onOpenChange={setPanel}
        title={<TaskTitle task={task} />}
        sub={panelSub}
        footer={
          <QuestionFooter
            questions={questions}
            draft={draft}
            replyOpen={replyOpen}
            onReply={() => setReplyToggled(true)}
            busy={busy}
            onSend={send}
          />
        }
      >
        <QuestionForm
          request={request}
          related={related}
          draft={draft}
          onChange={update}
          open={open}
          onOpen={setOpen}
          replyOpen={replyOpen}
          focusReply={replyToggled}
          onCloseReply={() => {
            setReplyToggled(false);
            update(setReply(draft, ""));
          }}
          onSend={send}
        />
      </ResponsivePanel>
    </>
  );
}
