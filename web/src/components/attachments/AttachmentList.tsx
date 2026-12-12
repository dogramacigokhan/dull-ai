import { attachmentUrl, isImage, sizeText } from "@shared/attachments";
import type { Attachment } from "@shared/types";
import { cn } from "@/lib/utils";
import { FILE_ICON, fileKind, opensInline } from "./fileIcon";

/**
 * Sent files (the owner's bubbles, the task description; d-0096): photos as rounded thumbnails in a grid as wide as
 * the bubble allows (272px at most, fixed boxes so nothing shifts when they load), other files as chips (icon, name,
 * size). A tap opens the file in a new tab, or downloads one the browser can't show. Nothing when there are none.
 */
export function AttachmentList({
  attachments,
  className,
}: {
  attachments: Attachment[] | undefined;
  className?: string;
}) {
  if (!attachments?.length) return null;
  const images = attachments.filter(isImage);
  const files = attachments.filter((a) => !isImage(a));
  // an odd one out at the end of a grid spans its row
  const wide = (i: number) => images.length > 1 && images.length % 2 === 1 && i === images.length - 1;
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      {images.length > 0 && (
        <div className={cn("grid w-[272px] max-w-full gap-1", images.length > 1 && "grid-cols-2")}>
          {images.map((a, i) => (
            <a
              key={a.id}
              href={attachmentUrl(a)}
              target="_blank"
              rel="noopener"
              className={cn("block overflow-hidden rounded-[12px] bg-fill", wide(i) && "col-span-2")}
            >
              <img
                src={attachmentUrl(a)}
                alt={a.name}
                loading="lazy"
                decoding="async"
                className={cn(
                  "block w-full object-cover",
                  images.length === 1 ? "aspect-[4/3]" : wide(i) ? "aspect-[2/1]" : "aspect-square",
                )}
              />
            </a>
          ))}
        </div>
      )}
      {files.map((a) => (
        <FileLink key={a.id} attachment={a} />
      ))}
    </div>
  );
}

function FileLink({ attachment: a }: { attachment: Attachment }) {
  const Icon = FILE_ICON[fileKind(a)];
  return (
    <a
      href={attachmentUrl(a)}
      {...(opensInline(a) ? { target: "_blank", rel: "noopener" } : { download: a.name })}
      className="flex min-h-11 min-w-0 items-center gap-2.5 rounded-[12px] bg-fill-2 py-1.5 pr-3 pl-2.5 text-[13.5px] leading-tight text-ink transition-transform duration-(--dur-1) [--icon:20px] active:scale-[.98]"
    >
      <Icon aria-hidden className="text-ink-2" />
      <span className="min-w-0 flex-1 truncate font-[550]">{a.name}</span>
      <span className="num flex-none text-xs text-ink-3">{sizeText(a.size)}</span>
    </a>
  );
}
