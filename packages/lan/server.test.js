import test from "node:test";
import assert from "node:assert/strict";
import { parsePlaylist, parseGuide, xmlTime } from "./server.js";
test("M3U retains channel metadata and drops non HTTP sources", () => {
  const c = parsePlaylist(
    '#EXTM3U\n#EXTINF:-1 tvg-id="one" group-title="News",News One\nhttps://example.com/live.m3u8\n#EXTINF:-1,Invalid\nfile:///windows/system.ini',
  );
  assert.equal(c.length, 1);
  assert.equal(c[0].name, "News One");
  assert.equal(c[0].epgId, "one");
  assert.equal(c[0].group, "News");
  assert.equal(
    c[0].id,
    parsePlaylist(
      '#EXTINF:-1 tvg-id="one",News One\nhttps://example.com/live.m3u8',
    )[0].id,
  );
});
test("XMLTV honours explicit time zone offsets", () => {
  assert.equal(xmlTime("20261206120000 -0600"), Date.UTC(2026, 11, 6, 18));
  assert.equal(xmlTime("20261206180000 +0000"), Date.UTC(2026, 11, 6, 18));
  assert.equal(xmlTime("not a date"), null);
  assert.throws(() => parseGuide("<!DOCTYPE tv><tv/>"), /Unsupported/);
});

import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
test("LAN guide hides provider credentials and setup is restricted to loopback", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ynotv-http-"));
  process.env.YNOTV_DATA_DIR = dir;
  process.env.YNOTV_PORT = "0";
  const { start } = await import("./server.js?integration");
  const playlist = "https://provider.example/list?password=private-test";
  await writeFile(
    path.join(dir, "sources.json"),
    JSON.stringify({ playlistUrl: playlist, guideUrl: "" }),
  );
  const source = async (url) => {
    const text =
      url === playlist
        ? '#EXTM3U\n#EXTINF:-1 tvg-id="one",News One\nhttps://provider.example/live.m3u8?password=private-test'
        : '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:6,\nsegment.ts\n';
    const response = Readable.from([Buffer.from(text)]);
    response.statusCode = 200;
    response.headers = {
      "content-type":
        url === playlist ? "text/plain" : "application/vnd.apple.mpegurl",
    };
    return { response, url };
  };
  const server = await start({ source });
  try {
    const base = "http://127.0.0.1:" + server.address().port;
    let catalog;
    for (let i = 0; i < 20; i++) {
      catalog = await (await fetch(base + "/api/guide")).json();
      if (catalog.channels.length) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(catalog.channels.length, 1);
    assert.equal(catalog.canConfigure, true);
    assert.equal(JSON.stringify(catalog).includes("private-test"), false);
    const manifest = await (
      await fetch(base + "/watch/" + catalog.channels[0].id)
    ).text();
    assert.match(manifest, /URI="\/media\/[a-f0-9]+"/);
    assert.match(manifest, /\n\/media\/[a-f0-9]+/);
    assert.equal(manifest.includes("provider.example"), false);
    const denied = await fetch(base + "/api/settings", {
      method: "POST",
      headers: {
        Origin: "http://foreign.example",
        "X-ynoTV-Action": "1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ playlistUrl: playlist }),
    });
    assert.equal(denied.status, 403);
    const privateSource = await fetch(base + "/api/settings", {
      method: "POST",
      headers: {
        Origin: base,
        "X-ynoTV-Action": "1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ playlistUrl: "file:///Windows/system.ini" }),
    });
    assert.equal(privateSource.status, 502);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true });
  }
});
