// A small local server, started by Playwright, in place of our own when the server of the site reads it. Each test
// gives its answer for an address that no other test uses, then asks what was received. Nothing leaves the machine.
import { createServer } from "node:http";

const PORT = Number(process.env.PORT);
const replies = new Map<string, unknown>(), received = new Map<string, string[]>();

const bodyOf = async (request: AsyncIterable<Buffer>) => {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part);
  return Buffer.concat(parts).toString();
};

createServer(async (request, response) => {
  const url = new URL(request.url!, "http://localhost"), [, control, key = ""] = url.pathname.split("/");
  const send = (status: number, body: string) => response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(body);

  // For the tests.
  if (control === "ready") return send(200, "{}");
  if (control === "replies") {
    replies.set(key, JSON.parse(await bodyOf(request)));
    return send(200, "{}");
  }
  if (control === "received") return send(200, JSON.stringify(received.get(key) ?? []));

  // For the site.
  const slug = url.searchParams.get("slug") ?? "", reply = replies.get(slug);
  received.set(slug, [...received.get(slug) ?? [], `${request.method} ${url.pathname}${url.search}`]);
  if (reply === undefined) return send(404, JSON.stringify({ error: "unknown-match" }));
  if (reply === "silent") return;
  if (reply === "network") return request.socket.destroy();
  if (reply === "status-500") return send(500, "{}");
  const { body } = reply as { body?: unknown };
  return send(200, typeof body === "string" ? body : JSON.stringify(reply));
}).listen(PORT);
