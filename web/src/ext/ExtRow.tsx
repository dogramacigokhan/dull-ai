import type { ReactNode } from "react";
import { PartBoundary } from "./PartBoundary";
import { rowRenderer, type ExtRowProps } from "./registry";

/**
 * An extension's log row: its renderer for the row's type when one is registered (inside a `wrap` element where the
 * place's list needs one around it), else `fallback`: the place's own plain row with the row's text. A renderer that
 * throws shows the fallback too (PartBoundary).
 */
export function ExtRow({
  fallback,
  wrap: Wrap,
  ...props
}: ExtRowProps & { fallback: ReactNode; wrap?: "li" }) {
  const Row = rowRenderer(props.row.ext, props.row.type);
  if (!Row) return fallback;
  // eslint-disable-next-line react-hooks/static-components -- registered once at start-up: the same component every render
  const row = <Row {...props} />;
  return (
    <PartBoundary what={`${props.row.ext}: row ${props.row.type}`} fallback={fallback}>
      {Wrap ? <Wrap>{row}</Wrap> : row}
    </PartBoundary>
  );
}
