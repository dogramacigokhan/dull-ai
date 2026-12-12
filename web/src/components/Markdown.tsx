import { memo, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";
import { rehypeRemoteImages } from "./markdownImages";
import { rehypeSourceOffsets } from "./markdownSource";
import { remarkTaskMentions } from "./remarkTaskMentions";
import { TaskMention } from "./TaskRef";

// Agent text (threads, run feed, briefs, plans) rendered as GitHub-flavoured markdown in the mock's type:
// paragraphs with a small gap, inline code as .inline chips, code blocks on the fill tone, links in the
// accent ink (new tab), task refs and ids linked to their task (remarkTaskMentions), a single newline as a line break
// (remark-breaks, like GitHub comments). No raw HTML (react-markdown's default). Images only from this site's uploads:
// any other is a link to it (rehypeRemoteImages), never loaded unasked (an agent could put data in its URL).
const LINK = "font-[550] text-accent-ink underline decoration-1 underline-offset-2";

const scrollers = (tabIndex?: number) =>
  ({
    pre: ({ node: _, ...props }) => (
      <pre
        tabIndex={tabIndex}
        className="overflow-x-auto rounded-md bg-fill px-3.5 py-3 text-[13px] leading-normal [&+*]:mt-2 [&>code]:bg-transparent [&>code]:p-0 [&>code]:text-[1em]"
        {...props}
      />
    ),
    table: ({ node: _, ...props }) => (
      <div tabIndex={tabIndex} className="overflow-x-auto [&+*]:mt-2">
        <table
          className="text-sm [&_td]:px-2 [&_td]:py-1 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left"
          {...props}
        />
      </div>
    ),
  }) satisfies Components;

const components = {
  p: ({ node: _, ...props }) => <p className="[&+*]:mt-2" {...props} />,
  a: ({ node: _, ...props }) => <a className={LINK} target="_blank" rel="noreferrer noopener" {...props} />,
  ul: ({ node: _, ...props }) => <ul className="list-disc pl-5 marker:text-ink-3 [&+*]:mt-2" {...props} />,
  ol: ({ node: _, ...props }) => <ol className="list-decimal pl-5 marker:text-ink-3 [&+*]:mt-2" {...props} />,
  li: ({ node: _, ...props }) => <li className="[&+li]:mt-0.5" {...props} />,
  h1: ({ node: _, ...props }) => <h3 className="font-semibold [&+*]:mt-1" {...props} />,
  h2: ({ node: _, ...props }) => <h3 className="font-semibold [&+*]:mt-1" {...props} />,
  h3: ({ node: _, ...props }) => <h3 className="font-semibold [&+*]:mt-1" {...props} />,
  h4: ({ node: _, ...props }) => <h4 className="font-semibold [&+*]:mt-1" {...props} />,
  code: ({ node: _, ...props }) => (
    <code className="rounded-[6px] bg-fill px-1.5 py-px text-[0.88em] text-ink" {...props} />
  ),
  blockquote: ({ node: _, ...props }) => (
    <blockquote className="border-l-2 border-ink-4 pl-3 text-ink-2 [&+*]:mt-2" {...props} />
  ),
  hr: () => <hr className="my-3 border-hairline" />,
  img: ({ node: _, ...props }) => <img loading="lazy" className="inline-block max-w-full rounded-md" {...props} />,
  "task-mention": ({ mention, children }: { mention?: string; children?: ReactNode }) =>
    mention ? <TaskMention mention={mention}>{children}</TaskMention> : children,
  ...scrollers(),
} as Components;

const inlineComponents: Components = { ...components, p: ({ node: _, ...props }) => <span {...props} /> };
const textOnly = ({ children }: { children?: ReactNode }) => children;
const noLinkComponents: Components = { ...components, a: textOnly };
const inlineNoLinkComponents: Components = { ...inlineComponents, a: textOnly };

// The field preview is aria-hidden, so nothing in it may take focus: links and task mentions are look-alike text.
const previewComponents = {
  ...components,
  ...scrollers(-1),
  a: ({ children }) => <span className={LINK}>{children}</span>,
  "task-mention": textOnly,
} as Components;

const INLINE = ["p", "span", "a", "strong", "em", "del", "code", "task-mention"];
const remarkPlugins = [remarkGfm, remarkBreaks, remarkTaskMentions];
// The origin is read per parse; tests render this without a window: no image passes there.
const remoteImages = () => rehypeRemoteImages(typeof window === "undefined" ? "" : window.location.origin)();
const rehypePlugins = [remoteImages];
const previewRehypePlugins = [remoteImages, rehypeSourceOffsets];

/**
 * Markdown text in the surrounding font size. `inline`: a `<span>` with phrasing content only and line breaks as
 * spaces (one-liners, truncated or clamped text, text inside a paragraph). `noLinks`: links as plain text (inside a
 * row link: no `<a>` in `<a>`). `preview`: the MarkdownTextarea preview (every text run carries its source offset in
 * `data-sp`, links are inert text). Memoized: the parse is the expensive part of the chat screens' rows, which
 * re-render on live task / agent updates with the same text (react-dev: memo after finding the hot path).
 */
export const Markdown = memo(function Markdown({
  children,
  className,
  inline,
  noLinks,
  preview,
}: {
  children: string;
  className?: string;
  inline?: boolean;
  noLinks?: boolean;
  preview?: boolean;
}) {
  const Wrapper = inline ? "span" : "div";
  const base = noLinks
    ? inline
      ? inlineNoLinkComponents
      : noLinkComponents
    : inline
      ? inlineComponents
      : components;
  return (
    <Wrapper className={cn("min-w-0 break-words", className)}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={preview ? previewRehypePlugins : rehypePlugins}
        components={preview ? previewComponents : base}
        allowedElements={inline ? INLINE : undefined}
        unwrapDisallowed={inline}
      >
        {children}
      </ReactMarkdown>
    </Wrapper>
  );
});
