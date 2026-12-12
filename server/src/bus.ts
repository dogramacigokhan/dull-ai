import type { Response } from "express";
import type { SseEventMap, SseEventName } from "../../shared/types.ts";

/** Server-Sent Events fan-out to every connected client (phone, desktop). */
const clients = new Set<Response>();

export function addClient(res: Response) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write(": connected\n\n");
  clients.add(res);
  const drop = () => clients.delete(res);
  res.on("close", drop);
  res.req.socket?.once("close", drop); // bun never emits the response's "close" when the client goes away
}

/** End every live stream (after a password change: they were opened with the old session). Clients reconnect. */
export function closeAll() {
  for (const c of clients) c.end();
  clients.clear();
}

/** Connected SSE clients (the system sampler only streams and samples processes while someone is watching). */
export const clientCount = () => clients.size;

const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

export function broadcast<K extends SseEventName>(event: K, data: SseEventMap[K]) {
  const payload = frame(event, data);
  for (const c of clients) c.write(payload);
}

/** One event to one client (e.g. the latest PC sample right after it connects). */
export function send<K extends SseEventName>(res: Response, event: K, data: SseEventMap[K]) {
  res.write(frame(event, data));
}

setInterval(() => broadcast("ping", {}), 20_000).unref();
