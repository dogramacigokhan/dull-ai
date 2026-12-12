import { StickyNote } from "lucide-react";
import { dayClock } from "@/lib/format";
import { useNow } from "@/lib/useNow";
import { Markdown } from "../Markdown";
import { ResponsivePanel } from "../ResponsivePanel";
import { Tag } from "../Tag";
import type { AnswerRecord, QuestionRecord } from "./history";
import { firstLine, questionKind } from "./model";
import { Option, Preview } from "./QuestionBody";

export function QuestionRecordSheet({
  record,
  open,
  onOpenChange,
}: {
  record: QuestionRecord;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const n = record.questions.length;
  return (
    <ResponsivePanel
      open={open}
      onOpenChange={onOpenChange}
      title={n > 1 ? `${n} questions` : "Question"}
      sub={<Times record={record} />}
    >
      <div className="flex min-w-0 flex-col gap-4">
        {record.context && <Markdown className="text-sm text-ink-2">{record.context}</Markdown>}
        {n === 0 && <p className="text-body font-[550]">{record.title}</p>}
        {n > 0 && (
          <div className="flex min-w-0 flex-col">
            {record.questions.map((a, i) => (
              <Answer key={i} a={a} />
            ))}
          </div>
        )}
        {record.answers && <Labeled label="Your answers">{record.answers}</Labeled>}
        {record.reply && <Labeled label="Your reply">{record.reply}</Labeled>}
      </div>
    </ResponsivePanel>
  );
}

function Times({ record }: { record: QuestionRecord }) {
  const now = useNow();
  return (
    <>
      Asked <span className="num">{dayClock(record.askedAt, now)}</span> ·{" "}
      {record.answeredAt ? (
        <>
          answered <span className="num">{dayClock(record.answeredAt, now)}</span>
        </>
      ) : (
        "not answered"
      )}
    </>
  );
}

function Answer({ a }: { a: AnswerRecord }) {
  const { q } = a;
  return (
    <section className="flex min-w-0 flex-col gap-3 border-t border-hairline py-4 first:border-t-0 first:pt-0 last:pb-0">
      {q.header && (
        <Tag tone="neutral" className="self-start">
          {q.header}
        </Tag>
      )}
      <Markdown className="text-body leading-normal font-[500] text-ink">{q.question}</Markdown>
      {q.description && <Markdown className="-mt-1.5 text-sm text-ink-3">{q.description}</Markdown>}
      {questionKind(q) === "choice" && (
        <ul aria-label={q.header || firstLine(q.question)} className="flex min-w-0 flex-col gap-1.5">
          {q.options.map((o) => (
            <li key={o.label}>
              <Option
                multi={q.multiSelect}
                checked={a.picked.includes(o.label)}
                label={o.label}
                description={o.description}
              />
            </li>
          ))}
          {a.own && (
            <li>
              <Option multi={q.multiSelect} checked own label="Other…" />
            </li>
          )}
        </ul>
      )}
      {a.own && <Text>{a.own}</Text>}
      {a.skipped && <p className="text-sm text-ink-3">Skipped</p>}
      {a.preview && <Preview label={a.preview.label} preview={a.preview.preview} />}
      {a.note && (
        <div className="flex min-w-0 flex-col gap-1">
          <span className="inline-flex items-center gap-1.5 text-xs font-[600] text-ink-3 [--icon:13px]">
            <StickyNote aria-hidden />
            Note
          </span>
          <Text>{a.note}</Text>
        </div>
      )}
    </section>
  );
}

function Labeled({ label, children }: { label: string; children: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <h3 className="text-[13px] font-[650] text-ink-2">{label}</h3>
      <Text>{children}</Text>
    </div>
  );
}

function Text({ children }: { children: string }) {
  return (
    <Markdown className="rounded-sm bg-fill px-3 py-2.5 text-[14px] leading-snug text-ink">
      {children}
    </Markdown>
  );
}
