// Rehearsal only: an HTTPS stand-in for the Caddy reverse proxy in deploy/Caddyfile. Serves the built website and portal
// by host name, forwards /api to the API with the visitor's address in X-Forwarded-For (a client-sent value is replaced,
// like Caddy), and adds the security headers given in REHEARSAL_HEADERS (read from the Caddyfile by the rehearsal script).
// argv: port certFile keyFile siteDir portalDir siteHost portalHost
import { createServer } from "node:https";
import { request } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
const [port, cert, key, siteDir, portalDir, siteHost, portalHost] = process.argv.slice(2);
const headers = JSON.parse(process.env.REHEARSAL_HEADERS);
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml" };
createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req, res) => {
  const host = (req.headers.host || "").split(":")[0];
  const site = host === siteHost ? "site" : host === portalHost ? "portal" : null;
  if (!site) { res.writeHead(421); return res.end(); }
  for (const [k, v] of Object.entries({ ...headers.common, "Content-Security-Policy": headers[site] })) res.setHeader(k, v);
  const fits = (p) => new RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$").test(req.url.split("?")[0]);
  for (const l of headers.late) if (!l.paths || l.paths.some(fits)) res.setHeader(l.name, l.value);
  if (req.url.startsWith("/api/")) {
    const h = { ...req.headers, "x-forwarded-for": req.socket.remoteAddress, "x-forwarded-proto": "https", "x-forwarded-host": req.headers.host };
    const up = request({ host: "127.0.0.1", port: 3000, path: req.url, method: req.method, headers: h }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on("error", () => { res.writeHead(502); res.end(); });
    return req.pipe(up);
  }
  const mapFile = site === "portal" && headers.portal_from_site.some(fits);   // the portal's map comes from the website's folder
  const root = site === "site" || mapFile ? siteDir : portalDir;
  let file = normalize(join(root, decodeURIComponent(req.url.split("?")[0])));
  let status = 200;
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  if (!file.startsWith(root) || !existsSync(file)) {
    if (site === "site") { file = join(root, "404.html"); status = 404; }   // QA-1: real 404 page, like Caddy's handle_errors
    else if (mapFile) { res.writeHead(404); return res.end(); }
    else file = join(root, "index.html");                                    // portal: try_files {path} /index.html
  }
  res.writeHead(status, { "Content-Type": types[extname(file)] || "application/octet-stream" });
  res.end(readFileSync(file));
}).listen(Number(port), "127.0.0.1");
