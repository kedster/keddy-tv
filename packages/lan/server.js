import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, createHash } from "node:crypto";
import { XMLParser } from "fast-xml-parser";

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir =
  process.env.YNOTV_DATA_DIR ||
  path.join(process.env.LOCALAPPDATA || here, "ynoTV", "lan");
const port = Number(process.env.YNOTV_PORT || 11471);
const configFile = path.join(dataDir, "sources.json");
const assets = new Map([
  ["/mpegts.js", ["node_modules/mpegts.js/dist/mpegts.js", "text/javascript"]],
  ["/", ["index.html", "text/html"]],
  ["/app.js", ["app.js", "text/javascript"]],
  ["/style.css", ["style.css", "text/css"]],
  ["/hls.js", ["node_modules/hls.js/dist/hls.min.js", "text/javascript"]],
]);
const blocked = new BlockList();
for (const [ip, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["100.64.0.0", 10],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
])
  blocked.addSubnet(ip, bits);
function publicUrl(value) {
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    (url.port && !["80", "443"].includes(url.port))
  ) {
    throw Error("Use a public HTTP or HTTPS provider URL.");
  }
  return url;
}
export async function upstream(value, redirects = 0) {
  const url = publicUrl(value);
  const addresses = await lookup(url.hostname, { all: true, family: 4 });
  if (
    !addresses.length ||
    addresses.some(({ address }) => blocked.check(address))
  )
    throw Error("Provider address is unavailable.");
  return new Promise((resolve, reject) => {
    const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(
      url,
      {
        headers: { "User-Agent": "ynoTV-LAN/1.0", Accept: "*/*" },
        lookup: (_host, options, done) => {
          if (options.all)
            done(null, [{ address: addresses[0].address, family: 4 }]);
          else done(null, addresses[0].address, 4);
        },
      },
      async (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
          res.resume();
          if (redirects >= 5 || !res.headers.location)
            return reject(Error("Provider redirect failed."));
          try {
            resolve(
              await upstream(
                new URL(res.headers.location, url).href,
                redirects + 1,
              ),
            );
          } catch (e) {
            reject(e);
          }
        } else if (res.statusCode >= 400) {
          res.resume();
          reject(Error("Provider returned HTTP " + res.statusCode));
        } else resolve({ response: res, url: url.href });
      },
    );
    req.setTimeout(25000, () => req.destroy(Error("Provider timed out.")));
    req.on("error", reject);
    req.end();
  });
}
let transport = upstream;
async function textSource(url, limit) {
  const { response } = await transport(url);
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > limit) {
      response.destroy();
      throw Error("Source exceeds the supported size.");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks)
    .toString("utf8")
    .replace(/^\uFEFF/, "");
}
export function parsePlaylist(text) {
  const channels = [];
  let pending;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("#EXTINF:")) {
      const attrs = Object.fromEntries(
        [...line.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]),
      );
      const comma = line.lastIndexOf(",");
      pending = {
        name: comma >= 0 ? line.slice(comma + 1).trim() : "Channel",
        epgId: attrs["tvg-id"] || "",
        group: attrs["group-title"] || "Channels",
      };
    } else if (pending && line && !line.startsWith("#")) {
      try {
        const url = publicUrl(line).href;
        channels.push({
          ...pending,
          format: /\.ts(?:\?|$)/i.test(url) ? "mpegts" : "hls",
          id: createHash("sha256")
            .update(pending.epgId + "\n" + url)
            .digest("hex")
            .slice(0, 20),
          url,
        });
      } catch {
        /* Skip unsupported playlist entries. */
      }
      pending = undefined;
    }
  }
  if (channels.length > 15000) throw Error("Playlist has too many channels.");
  return channels;
}
export function xmlTime(value) {
  const m = String(value).match(
    /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-])(\d{2})(\d{2})$/,
  );
  if (!m) return null;
  const offset = (Number(m[8]) * 60 + Number(m[9])) * (m[7] === "+" ? 1 : -1);
  const result =
    Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) -
    offset * 60000;
  return Number.isFinite(result) ? result : null;
}
const list = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
function content(value) {
  return typeof value === "object"
    ? String(value?.["#text"] || "")
    : String(value || "");
}
export function parseGuide(text) {
  if (/<!DOCTYPE|<!ENTITY/i.test(text))
    throw Error("Unsupported XML guide format.");
  const xml = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "",
    processEntities: false,
    parseTagValue: false,
  }).parse(text);
  const now = Date.now();
  const guide = Object.create(null);
  for (const item of list(xml.tv?.programme)) {
    const start = xmlTime(item.start),
      end = xmlTime(item.stop);
    if (!start || !end || end <= now - 3600000 || start > now + 7 * 86400000)
      continue;
    const key = String(item.channel || "");
    (guide[key] ??= []).push({
      start,
      end,
      title: content(list(item.title)[0]) || "Untitled",
      description: content(list(item.desc)[0]),
    });
  }
  for (const entries of Object.values(guide))
    entries.sort((a, b) => a.start - b.start);
  return guide;
}
let config = {},
  channels = [],
  guide = Object.create(null),
  updated = null,
  problem = "",
  refreshing;
const resources = new Map();
function resource(url) {
  // Keep short opaque URLs so provider credentials never appear in the browser.
  if (resources.size > 60000) resources.clear();
  const id = randomBytes(18).toString("hex");
  resources.set(id, { url, expires: Date.now() + 6 * 3600000 });
  return "/media/" + id;
}
async function refresh() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    if (!config.playlistUrl) return;
    try {
      const next = parsePlaylist(
        await textSource(config.playlistUrl, 16 * 1024 * 1024),
      );
      if (!next.length) throw Error("No HTTP channels found in this playlist.");
      channels = next;
      if (config.guideUrl)
        guide = parseGuide(await textSource(config.guideUrl, 48 * 1024 * 1024));
      else guide = {};
      updated = new Date().toISOString();
      problem = "";
    } catch (error) {
      problem = error.message.replace(/https?:\/\/\S+/g, "[provider]");
    }
  })().finally(() => {
    refreshing = undefined;
  });
  return refreshing;
}
function isLocal(req) {
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
    req.socket.remoteAddress,
  );
}
function allowed(req) {
  if (isLocal(req)) return true;
  const address = req.socket.remoteAddress?.replace(/^::ffff:/, "");
  const lan = new BlockList();
  for (const [name, items] of Object.entries(networkInterfaces())) {
    if (!/^(Ethernet|Wi-Fi|WLAN)(?:\s|$)/i.test(name)) continue;
    for (const ip of items || [])
      if (ip.family === "IPv4" && !ip.internal && ip.cidr) {
        // BlockList requires the subnet base, not the interface address.
        const bits = Number(ip.cidr.split("/")[1]),
          parts = ip.address.split(".").map(Number);
        const value = parts.reduce((a, n) => (a << 8) | n, 0) >>> 0,
          mask = bits ? (0xffffffff << (32 - bits)) >>> 0 : 0;
        const base = (value & mask) >>> 0;
        lan.addSubnet(
          [
            base >>> 24,
            (base >>> 16) & 255,
            (base >>> 8) & 255,
            base & 255,
          ].join("."),
          bits,
        );
      }
  }
  return isIP(address) === 4 && lan.check(address);
}
function send(res, status, body) {
  res
    .writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    })
    .end(JSON.stringify(body));
}
async function body(req) {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (Buffer.byteLength(text) > 16384) throw Error("Settings are too large.");
  }
  return JSON.parse(text);
}
async function media(req, res, url) {
  const { response: remote, url: finalUrl } = await transport(url);
  const type = String(remote.headers["content-type"] || "");
  if (type.includes("mpegurl") || /\.m3u8(?:\?|$)/i.test(finalUrl)) {
    let text = "";
    for await (const chunk of remote) {
      text += chunk;
      if (text.length > 2 * 1024 * 1024) throw Error("Manifest is too large.");
    }
    const rewritten = text
      .split(/\r?\n/)
      .map((line) => {
        if (line.startsWith("#"))
          return line.replace(
            /URI="([^"]+)"/g,
            (_all, uri) =>
              'URI="' + resource(new URL(uri, finalUrl).href) + '"',
          );
        return line.trim()
          ? resource(new URL(line.trim(), finalUrl).href)
          : line;
      })
      .join("\n");
    res
      .writeHead(200, {
        "Content-Type": "application/vnd.apple.mpegurl",
        "Cache-Control": "no-store",
      })
      .end(rewritten);
  } else {
    res.writeHead(200, {
      "Content-Type": type || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    res.on("close", () => remote.destroy());
    remote.on("error", () => res.destroy());
    remote.pipe(res);
  }
}
export async function start({ source = upstream } = {}) {
  transport = source;
  await mkdir(dataDir, { recursive: true });
  try {
    config = JSON.parse(await readFile(configFile, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const server = createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; media-src 'self' blob:; connect-src 'self'; worker-src blob:; frame-ancestors 'none'; base-uri 'none'",
    );
    if (!allowed(req)) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url, "http://localhost");
    try {
      if (req.method === "GET" && assets.has(url.pathname)) {
        const [file, mime] = assets.get(url.pathname);
        res
          .writeHead(200, {
            "Content-Type": mime + "; charset=utf-8",
            "Cache-Control": "no-cache",
          })
          .end(await readFile(path.join(here, file)));
        return;
      }
      if (req.method === "GET" && url.pathname === "/healthz") {
        send(res, 200, {
          status: "ok",
          configured: !!config.playlistUrl,
          channels: channels.length,
          updated,
          error: problem,
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/guide") {
        send(res, 200, {
          channels: channels.map(({ url, ...item }) => ({
            ...item,
            programmes: (Object.hasOwn(guide, item.epgId)
              ? guide[item.epgId]
              : []
            ).slice(0, 80),
          })),
          updated,
          error: problem,
          configured: !!config.playlistUrl,
          canConfigure: isLocal(req),
        });
        return;
      }
      if (
        req.method === "POST" &&
        ["/api/settings", "/api/refresh"].includes(url.pathname)
      ) {
        if (
          !isLocal(req) ||
          !/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(
            req.headers.host || "",
          ) ||
          req.headers.origin !== "http://" + req.headers.host ||
          req.headers["x-ynotv-action"] !== "1"
        ) {
          send(res, 403, { error: "Configure sources from the host PC." });
          return;
        }
        if (url.pathname === "/api/settings") {
          const input = await body(req);
          const next = {
            playlistUrl: publicUrl(input.playlistUrl).href,
            guideUrl: input.guideUrl ? publicUrl(input.guideUrl).href : "",
          };
          // Validate the playlist before replacing a working configuration.
          const found = parsePlaylist(
            await textSource(next.playlistUrl, 16 * 1024 * 1024),
          );
          if (!found.length)
            throw Error("No supported channels found in the playlist.");
          const nextGuide = next.guideUrl
            ? parseGuide(await textSource(next.guideUrl, 48 * 1024 * 1024))
            : {};
          if (refreshing) await refreshing;
          const staged = configFile + ".next";
          await writeFile(staged, JSON.stringify(next), { mode: 0o600 });
          await rename(staged, configFile);
          config = next;
          channels = found;
          guide = nextGuide;
          updated = new Date().toISOString();
          problem = "";
        } else await refresh();
        send(res, 200, { ok: true });
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/watch/")) {
        const channel = channels.find((c) => c.id === url.pathname.slice(7));
        if (!channel) {
          res.writeHead(404).end();
          return;
        }
        await media(req, res, channel.url);
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/media/")) {
        const entry = resources.get(url.pathname.slice(7));
        if (!entry || entry.expires < Date.now()) {
          res.writeHead(404).end();
          return;
        }
        await media(req, res, entry.url);
        return;
      }
      res.writeHead(404).end();
    } catch (error) {
      if (!res.headersSent)
        send(res, 502, {
          error: error.message.replace(/https?:\/\/\S+/g, "[provider]"),
        });
      else res.destroy();
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", resolve);
  });
  void refresh();
  const timer = setInterval(() => void refresh(), 4 * 3600000);
  timer.unref();
  console.log("ynoTV LAN listening on port " + port);
  return server;
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  start().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
