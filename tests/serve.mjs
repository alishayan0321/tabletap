// TableTap test tooling: tiny static file server for the project folder (no dependencies).
// Usage: node tests/serve.mjs [port] [rootDir]
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(here, "..");

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

// Starts the static server; resolves with { server, port, url } once listening.
export function startServer(port = 0, root = PROJECT_ROOT) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      let pathname = decodeURIComponent(url.pathname);
      if (pathname.endsWith("/")) pathname += "index.html";
      const filePath = path.normalize(path.join(root, pathname));
      if (!filePath.startsWith(root)) { res.writeHead(403); res.end("Forbidden"); return; }
      const data = await readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { "Content-Type": TYPES[ext] || "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.end(data);
    } catch (error) {
      if (req.url === "/favicon.ico" || req.url.endsWith("/favicon.ico")) {
        // The test server answers the browser's automatic icon probe with 204 so console checks stay meaningful.
        res.writeHead(204); res.end(); return;
      }
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const actual = server.address().port;
      resolve({ server, port: actual, url: "http://127.0.0.1:" + actual });
    });
  });
}

// CLI entry: node tests/serve.mjs 8000
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] || 8000);
  const { url } = await startServer(port);
  console.log("TableTap test server at " + url);
}
