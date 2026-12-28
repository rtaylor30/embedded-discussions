import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const port = Number(process.env.PORT ?? 8917);
const server = createServer(async (request,response) => {
  if (request.url === "/") {
    response.writeHead(302, { Location:"/tests/workbench.html" }).end();
    return;
  }
  const route = request.url;
  if (!/^\/(build\.mjs|(?:src|tests|dist)\/[\w.-]+\.(?:html|mjs))$/.test(route)) {
    response.writeHead(404).end();
    return;
  }
  try {
    const data = await readFile(new URL(".." + route,import.meta.url));
    const type = route.endsWith(".html") ? "text/html" : "text/javascript";
    response.writeHead(200, { "Content-Type":type+"; charset=utf-8", "Cache-Control":"no-store" }).end(data);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(port, "127.0.0.1", () => console.log("http://127.0.0.1:" + server.address().port + "/tests/workbench.html"));
