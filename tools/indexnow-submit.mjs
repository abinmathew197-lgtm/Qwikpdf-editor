#!/usr/bin/env node
// Tell IndexNow (Bing, Yandex, Seznam, Naver and others) which pages changed.
//
// Usage:
//   node tools/indexnow-submit.mjs --before <sha> --after <sha>   # pages changed between two commits
//   node tools/indexnow-submit.mjs --all                           # every URL in public/sitemap.xml
//   add --dry-run to print the request without sending it
//
// Only URLs listed in public/sitemap.xml are submitted (plus URLs that were just
// removed from it, so search engines learn they are gone). The key is the
// <key>.txt file in public/, which Firebase serves at the site root. The key is
// public by design, so no secret is needed.
//
// This script never exits with an error: a failed ping must not fail a deploy.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const SITE = "https://qwikpdf.com";
const HOST = new URL(SITE).host;
const ENDPOINT = process.env.INDEXNOW_ENDPOINT || "https://api.indexnow.org/indexnow";
const PUBLIC_DIR = "public";
const SITEMAP = `${PUBLIC_DIR}/sitemap.xml`;
const MAX_URLS = 10000; // IndexNow limit per POST

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const log = (msg) => console.log(`[indexnow] ${msg}`);
const warn = (msg) => console.log(`::warning title=IndexNow::${msg}`);

function git(...a) {
  return execFileSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

// The key file: a .txt file in public/ whose name (without .txt) is the key and
// whose content is that same key. IndexNow keys are 8-128 chars of a-z A-Z 0-9 -.
export function findKey(dir = PUBLIC_DIR) {
  for (const f of readdirSync(dir)) {
    const m = /^([a-zA-Z0-9-]{8,128})\.txt$/.exec(f);
    if (!m) continue;
    const body = readFileSync(join(dir, f), "utf8").replace(/^\uFEFF/, "").trim();
    if (body === m[1]) return m[1];
  }
  return null;
}

export function sitemapUrls(xml) {
  return new Set(
    [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)]
      .map((m) => m[1].replace(/&amp;/g, "&"))
      .filter((u) => {
        try {
          return new URL(u).host === HOST;
        } catch {
          return false;
        }
      })
  );
}

// public/index.html -> https://qwikpdf.com/ ; public/blog/x.html -> https://qwikpdf.com/blog/x.html
export function fileToUrl(path) {
  if (!path.startsWith(`${PUBLIC_DIR}/`)) return null;
  let rel = path.slice(PUBLIC_DIR.length + 1);
  if (rel === "index.html") rel = "";
  else if (rel.endsWith("/index.html")) rel = rel.slice(0, -"index.html".length);
  return `${SITE}/${rel}`;
}

function sitemapAt(sha) {
  try {
    return sitemapUrls(git("show", `${sha}:${SITEMAP}`));
  } catch {
    return new Set();
  }
}

export function changedUrls(before, after) {
  const now = sitemapAt(after);
  const then = sitemapAt(before);
  const urls = new Set();
  // Pages whose file changed and that are in the sitemap.
  const diff = git("diff", "--name-only", "--no-renames", before, after).split("\n").filter(Boolean);
  for (const f of diff) {
    const u = fileToUrl(f);
    if (u && (now.has(u) || then.has(u))) urls.add(u);
  }
  // Pages added to or removed from the sitemap, even if their file didn't change.
  for (const u of now) if (!then.has(u)) urls.add(u);
  for (const u of then) if (!now.has(u)) urls.add(u);
  return [...urls].sort();
}

async function keyIsLive(key) {
  const url = `${SITE}/${key}.txt`;
  for (let i = 1; i <= 6; i++) {
    try {
      const r = await fetch(url, { cache: "no-store", headers: { "Cache-Control": "no-cache" } });
      const body = (await r.text()).replace(/^\uFEFF/, "").trim();
      if (r.ok && body === key) return true;
      log(`key file check ${i}: HTTP ${r.status}`);
    } catch (e) {
      log(`key file check ${i}: ${e.message}`);
    }
    await new Promise((res) => setTimeout(res, 10000));
  }
  return false;
}

const MEANING = {
  200: "accepted",
  202: "received, key check pending",
  400: "bad request",
  403: "key not valid (key file not found or wrong content)",
  422: "URLs don't belong to the host, or key doesn't match",
  429: "too many requests",
};

async function main() {
  const dryRun = flag("--dry-run");
  const key = findKey();
  if (!key) return warn(`no key file found in ${PUBLIC_DIR}/ (expected <key>.txt containing the key)`);

  let urls;
  if (flag("--all")) {
    urls = [...sitemapUrls(readFileSync(SITEMAP, "utf8"))].sort();
  } else {
    const before = opt("--before");
    const after = opt("--after") || "HEAD";
    if (!before || /^0+$/.test(before)) {
      log("no previous commit to compare with, submitting the whole sitemap");
      urls = [...sitemapUrls(readFileSync(SITEMAP, "utf8"))].sort();
    } else {
      try {
        urls = changedUrls(before, after);
      } catch (e) {
        return warn(`could not compare ${before}..${after}: ${e.message.split("\n")[0]}`);
      }
    }
  }

  if (urls.length === 0) return log("no pages in the sitemap changed, nothing to submit");
  urls = urls.slice(0, MAX_URLS);

  const payload = { host: HOST, key, keyLocation: `${SITE}/${key}.txt`, urlList: urls };
  log(`${urls.length} URL(s):\n  ${urls.join("\n  ")}`);
  if (dryRun) {
    log(`dry run, would POST to ${ENDPOINT}:\n${JSON.stringify(payload, null, 2)}`);
    return;
  }

  if (!process.env.INDEXNOW_SKIP_KEY_CHECK && !(await keyIsLive(key))) {
    return warn(`${SITE}/${key}.txt is not serving the key yet, skipped this submission`);
  }

  try {
    const r = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(payload),
    });
    const text = (await r.text()).slice(0, 300);
    const msg = `HTTP ${r.status} ${MEANING[r.status] || ""}${text ? ` ${text}` : ""}`.trim();
    if (r.status === 200 || r.status === 202) log(`submitted: ${msg}`);
    else warn(`submission not accepted: ${msg}`);
  } catch (e) {
    warn(`request failed: ${e.message}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => warn(`unexpected error: ${e.message}`));
}
