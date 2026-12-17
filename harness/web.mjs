import dns from "node:dns/promises";
import https from "node:https";
import ip from "ipaddr.js";
import { JSDOM } from "jsdom";
import { Readability } from "@mozilla/readability";
import { chromium } from "playwright-core";
import path from "node:path";
import fs from "node:fs";
const cache = new Map();
export function publicUrl(raw) {
  let u = new URL(raw);
  if (
    u.protocol !== "https:" ||
    u.port ||
    u.username ||
    u.password ||
    !u.hostname.includes(".") ||
    ip.isValid(u.hostname) ||
    /(\.local|\.internal|\.localhost|\.home\.arpa)\.?$/i.test(u.hostname)
  )
    throw Error("Use a public HTTPS hostname on port 443");
  return u;
}
export async function download(raw, redirects = 4, headers = {}) {
  const u = publicUrl(raw),
    addresses = await dns.lookup(u.hostname, { all: true, family: 4 });
  if (
    !addresses.length ||
    addresses.some((a) => ip.process(a.address).range() !== "unicast")
  )
    throw Error("Non-public address blocked");
  const res = await new Promise((ok, no) => {
    let req = https.get(
      u,
      {
        agent: false,
        family: 4,
        lookup: (_, opts, cb) =>
          opts.all ? cb(null, addresses) : cb(null, addresses[0].address, 4),
        signal: AbortSignal.timeout(12000),
        headers: { "user-agent": "PiResearch/1.0", ...headers },
      },
      ok,
    );
    req.on("error", no);
  });
  if (
    res.statusCode >= 300 &&
    res.statusCode < 400 &&
    redirects &&
    res.headers.location &&
    !Object.keys(headers).length
  ) {
    res.destroy();
    return download(new URL(res.headers.location, u), redirects - 1);
  }
  if (res.statusCode !== 200) {
    res.destroy();
    throw Error("HTTP " + res.statusCode + " from " + u.host);
  }
  let chunks = [],
    n = 0;
  for await (const b of res) {
    n += b.length;
    if (n > 6000000) throw Error("Response over 6 MB");
    chunks.push(b);
  }
  return {
    url: u.href,
    body: Buffer.concat(chunks),
    type: res.headers["content-type"] || "text/plain",
  };
}
async function cached(key, live, fn) {
  let c = cache.get(key);
  if (c && !live && Date.now() - c.time < 600000) return c.value;
  let value = await fn();
  if (cache.size >= 30) cache.delete(cache.keys().next().value);
  cache.set(key, { value, time: Date.now() });
  return value;
}
async function search(query) {
  const q = encodeURIComponent(query),
    json = async (url, headers) =>
      JSON.parse((await download(url, 0, headers)).body.toString());
  if (process.env.BRAVE_SEARCH_API_KEY) {
    let v = await json(
      "https://api.search.brave.com/res/v1/web/search?count=8&q=" + q,
      { "X-Subscription-Token": process.env.BRAVE_SEARCH_API_KEY },
    );
    return {
      provider: "Brave",
      results: v.web.results.map(({ title, url, description }) => ({
        title,
        url,
        description,
      })),
    };
  }
  const sources = [
    [
      "MDN",
      "https://developer.mozilla.org/api/v1/search?q=" + q,
      (v) =>
        v.documents.map((d) => [
          d.title,
          "https://developer.mozilla.org" + d.mdn_url,
          d.summary,
        ]),
    ],
    [
      "GitHub",
      "https://api.github.com/search/repositories?per_page=4&q=" + q,
      (v) => v.items.map((d) => [d.full_name, d.html_url, d.description]),
    ],
    [
      "Microsoft Learn",
      "https://learn.microsoft.com/api/search?locale=en-us&search=" + q,
      (v) => v.results.map((d) => [d.title, d.url, d.description]),
    ],
    [
      "Wikipedia",
      "https://en.wikipedia.org/w/api.php?action=opensearch&format=json&search=" +
        q,
      (v) => v[1].map((t, i) => [t, v[3][i]]),
    ],
    [
      "npm",
      "https://registry.npmjs.org/-/v1/search?size=3&text=" + q,
      (v) =>
        v.objects.map(({ package: d }) => [d.name, d.links.npm, d.description]),
    ],
  ];
  const groups = await Promise.allSettled(
    sources.map(async ([source, url, parse]) =>
      parse(await json(url))
        .slice(0, 3)
        .map(([title, url, d]) => ({
          source,
          title,
          url,
          description: d?.slice(0, 320),
        })),
    ),
  );
  const results = groups.flatMap((g) => g.value || []);
  if (!results.length)
    throw Error(
      "No index results. Try shorter terms or set BRAVE_SEARCH_API_KEY for general search.",
    );
  return {
    provider: "Public developer indexes + Wikipedia",
    results,
    unavailable: sources
      .filter((s, i) => groups[i].status === "rejected")
      .map((s) => s[0]),
  };
}
async function article(url) {
  let r = await download(url);
  if (r.type.includes("application/pdf")) {
    let pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
    let doc = await pdf.getDocument({
      data: new Uint8Array(r.body),
      useSystemFonts: false,
      isEvalSupported: false,
    }).promise;
    let text = "";
    try {
      for (let i = 1; i <= Math.min(60, doc.numPages); i++)
        text +=
          "\nPage " +
          i +
          "\n" +
          (await (await doc.getPage(i)).getTextContent()).items
            .map((t) => t.str)
            .join(" ");
    } finally {
      await doc.destroy();
    }
    return { url: r.url, text: text.slice(0, 500000) };
  }
  if (!r.type.includes("html"))
    return { url: r.url, text: r.body.toString().slice(0, 500000) };
  let dom = new JSDOM(r.body, { url: r.url }),
    d = dom.window.document;
  try {
    let links = [...d.links]
      .filter((l) => l.textContent.trim() && l.href.startsWith("https:"))
      .slice(0, 30)
      .map((l) => [l.textContent.trim().slice(0, 80), l.href.slice(0, 450)]);
    let article = new Readability(d.cloneNode(true)).parse();
    return {
      url: r.url,
      title: d.title,
      links,
      text: (article?.textContent || d.body.textContent)
        .replace(/\s+/g, " ")
        .slice(0, 500000),
    };
  } finally {
    dom.window.close();
  }
}
export async function web(action, a) {
  if (action === "web_search")
    return cached("q:" + a.query, a.live, () => search(a.query));
  let { text, ...meta } = await cached("u:" + a.url, a.live, () =>
    article(a.url),
  );
  if (action === "web_find") {
    let pos = text.toLowerCase().indexOf(a.query.toLowerCase(), a.offset || 0);
    return {
      url: meta.url,
      position: pos,
      excerpt: pos < 0 ? "" : text.slice(Math.max(0, pos - 450), pos + 1200),
    };
  }
  let n = a.offset || 0;
  return { ...meta, length: text.length, text: text.slice(n, n + 12000) };
}
export async function browser(r, a) {
  const local = !!a.path;
  const u = local
    ? new URL("/" + a.path.replaceAll("\\", "/"), "https://workspace.invalid")
    : publicUrl(a.url);
  if (local && u.hostname !== "workspace.invalid")
    throw Error("Invalid local page");
  const b = await chromium.launch({
    channel: "msedge",
    headless: true,
    chromiumSandbox: true,
    proxy: { server: "http://127.0.0.1:1", bypass: "<-loopback>" },
    args: [
      "--disable-background-networking",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    ],
  });
  let errors = [];
  try {
    const ctx = await b.newContext({
      serviceWorkers: "block",
      acceptDownloads: false,
      viewport: { width: 1280, height: 800 },
    });
    await ctx.routeWebSocket("**/*", (ws) => ws.close());
    let requests = 0;
    await ctx.route("**/*", async (route) => {
      try {
        let req = route.request(),
          v = new URL(req.url());
        if (++requests > 50 || v.origin !== u.origin || req.method() !== "GET")
          return await route.abort();
        let contentType, body;
        if (local) {
          const name = decodeURIComponent(v.pathname.slice(1));
          contentType = {
            ".html": "text/html",
            ".css": "text/css",
            ".js": "text/javascript",
            ".mjs": "text/javascript",
            ".svg": "image/svg+xml",
            ".json": "application/json",
            ".png": "image/png",
            ".jpg": "image/jpeg",
          }[path.extname(name)];
          if (!contentType) return await route.abort();
          body = Buffer.from(await r.helper("asset", { path: name }), "base64");
        } else {
          let resp = await download(v, 0);
          body = resp.body;
          contentType = resp.type;
        }
        await route.fulfill({ contentType, body });
      } catch {
        await route.abort().catch(() => {});
      }
    });
    let page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message.slice(0, 500)));
    page.setDefaultTimeout(5000);
    await page.goto(u.href, { timeout: 25000 });
    for (let s of (a.steps || []).slice(0, 12)) {
      const loc = page.locator(s.selector);
      if (s.action === "click") await loc.click();
      else if (s.action === "fill") await loc.fill(s.value);
      else if (s.action === "press") await loc.press(s.value);
      else await loc.waitFor({ state: "visible" });
    }
    let text = (await page.locator("body").innerText()).slice(0, 8000);
    let shot = await page.screenshot({ type: "jpeg", quality: 75 });
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            title: await page.title(),
            text,
            errors: errors.slice(0, 10),
          }),
        },
        {
          type: "image",
          mimeType: "image/jpeg",
          data: shot.toString("base64"),
        },
      ],
      details: { errors },
    };
  } finally {
    await b.close();
  }
}
