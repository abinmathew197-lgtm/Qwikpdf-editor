#!/usr/bin/env python3
"""Build the Hindi copies of QwikPDF pages.

Each Hindi page is generated from its English page in public/, so the tool code
underneath stays the same. Translations live in tools/i18n/hi/:

  common.json      strings shared by many pages (nav, footer, tool names)
  <page>.json      strings for one page

A translation file can hold:
  "text":    {English: Hindi} for visible text, attributes, meta tags and JSON-LD.
             Keys are the element's inner HTML with spaces collapsed (run
             tools/i18n/extract.py PAGE to list what is still missing).
  "runtime": {English: Hindi} for text that the page's scripts put on screen later
             (toasts, progress, alerts). qwk-i18n.js swaps these in the browser.
  "patterns":[[regex, replacement]] the same, for messages with numbers or names.
  "js":      [[old, new]] exact replacements inside the page's inline scripts.
  "jsmap":   {English: Hindi} quoted string literals in inline scripts ('x' or "x").
  "raw":     [[old, new]] exact replacements in the finished Hindi HTML.
  "drop":    CSS selectors removed from the Hindi page (English-only sections).
  "jsonld_drop_keys": JSON-LD keys left out of the Hindi page (e.g. claims to check).
  "skip":    CSS selectors qwk-i18n.js must never touch (PDF content, file names).

Usage:
  python3 tools/i18n/build-hi-pages.py          build all pages, update English
                                                 pages' hreflang + switcher, sitemap
  python3 tools/i18n/build-hi-pages.py --check  also fail if any English text is
                                                 left untranslated
"""
import json
import os
import re
import sys
from datetime import date

from bs4 import BeautifulSoup, NavigableString

sys.path.insert(0, os.path.dirname(__file__))
from units import page_units, attr_units, norm, inner, has_text  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, "..", ".."))
PUBLIC = os.path.join(ROOT, "public")
SITE = "https://qwikpdf.com"

# English page -> Hindi copy (path under public/). Order = sitemap order.
PAGES = [
    "index.html",
    "blank-pdf-pages.html",
    "sample-pdf-with-text-and-images.html",
    "pdf-organizer.html",
    "pdf-merger.html",
    "sample-pdf-by-page-count.html",
    "pdf-to-png-converter.html",
    "add-image-to-pdf.html",
    "count-pdf-pages-online.html",
    "sample-pdf-by-page-count-text-and-images.html",
]

JSONLD_SKIP_KEYS = {"@context", "@type", "url", "@id", "image", "logo", "sameAs", "item",
                    "applicationCategory", "operatingSystem", "priceCurrency", "price",
                    "inLanguage", "datePublished", "dateModified", "contentUrl",
                    "thumbnailUrl", "encodingFormat", "screenshot", "downloadUrl",
                    "installUrl", "fileFormat", "softwareVersion", "browserRequirements",
                    "totalTime", "estimatedCost", "duration", "ratingValue", "reviewCount",
                    "bestRating", "worstRating", "position", "width", "height"}

SWITCH_CSS = (".qwk-lang{display:flex;justify-content:flex-end;align-items:center;gap:8px;"
              "padding:5px 14px;background:#015f57;color:#cfe9e6;font:600 13px/1.5 system-ui,"
              "-apple-system,'Segoe UI',Roboto,'Noto Sans Devanagari',sans-serif;position:relative;z-index:50}"
              ".qwk-lang a{color:#fff;text-decoration:none;padding:1px 6px;border-radius:6px}"
              ".qwk-lang a:hover{background:rgba(255,255,255,.15)}"
              ".qwk-lang a[aria-current]{background:rgba(255,255,255,.22)}"
              "body.editing .qwk-lang{display:none}")
HI_FONT_CSS = (":lang(hi) body{font-family:'Plus Jakarta Sans','Noto Sans Devanagari',"
               "-apple-system,'Segoe UI',Roboto,sans-serif}")
FONT_HREF = ("https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:"
             "wght@400;500;600;700&display=swap")
MARK = "qwk-i18n"


def url_of(page, lang):
    base = "" if page == "index.html" else page
    return f"{SITE}/{'hi/' if lang == 'hi' else ''}{base}"


def load(name):
    p = os.path.join(HERE, "hi", name)
    if not os.path.exists(p):
        return {}
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def plain(html):
    """Text of an HTML snippet, as JSON-LD answers usually repeat it."""
    return norm(BeautifulSoup(re.sub(r"<br\s*/?>", " ", html), "html.parser").get_text())


def frag(html):
    return BeautifulSoup(html, "html.parser")


class Missing(list):
    def add(self, s):
        s = norm(s)
        if s and has_text(s) and s not in self:
            self.append(s)


def switcher(page, lang):
    en, hi = url_of(page, "en"), url_of(page, "hi")
    cur_en = ' aria-current="page"' if lang == "en" else ""
    cur_hi = ' aria-current="page"' if lang == "hi" else ""
    label = "भाषा" if lang == "hi" else "Language"
    return (f'<nav class="qwk-lang" aria-label="{label}" data-no-i18n="">'
            f'<a href="{en}" hreflang="en" lang="en"{cur_en}>English</a>'
            f'<a href="{hi}" hreflang="hi" lang="hi"{cur_hi}>हिन्दी</a></nav>')


def hreflang_tags(page):
    en, hi = url_of(page, "en"), url_of(page, "hi")
    return (f'<link rel="alternate" hreflang="en" href="{en}">\n'
            f'<link rel="alternate" hreflang="hi" href="{hi}">\n'
            f'<link rel="alternate" hreflang="x-default" href="{en}">\n')


# ---------------------------------------------------------------- English side
def update_english(page):
    """Add hreflang links and the language switcher to the English page (idempotent)."""
    path = os.path.join(PUBLIC, page)
    with open(path, encoding="utf-8") as f:
        src = f.read()
    src = re.sub(r"<!-- qwk-i18n:start -->.*?<!-- qwk-i18n:end -->\n?", "", src, flags=re.S)
    head_block = (f"<!-- qwk-i18n:start -->\n{hreflang_tags(page)}"
                  f"<style>{SWITCH_CSS}</style>\n<!-- qwk-i18n:end -->\n")
    src = re.sub(r"(<link rel=\"canonical\"[^>]*>\n?)", lambda m: m.group(1) + head_block, src, count=1)
    if "qwk-i18n:start" not in src:
        sys.exit(f"{page}: no canonical link to anchor hreflang tags")
    body = f"<!-- qwk-i18n:start -->{switcher(page, 'en')}<!-- qwk-i18n:end -->\n"
    src, n = re.subn(r"(<body[^>]*>\n?)", lambda m: m.group(1) + body, src, count=1)
    if not n:
        sys.exit(f"{page}: no <body> tag")
    with open(path, "w", encoding="utf-8") as f:
        f.write(src)


# ------------------------------------------------------------------ Hindi side
def build_hindi(page, common, check):
    spec = load(page.replace(".html", ".json"))
    text = dict(common.get("text", {}))
    text.update(spec.get("text", {}))
    # JSON-LD answers often repeat a visible answer as plain text.
    auto = {}
    for k, v in text.items():
        if "<" in k:
            auto.setdefault(plain(k), plain(v))
    missing = Missing()

    def tr(s):
        k = norm(s)
        if k in text:
            return text[k]
        if k in auto:
            return auto[k]
        missing.add(k)
        return None

    with open(os.path.join(PUBLIC, page), encoding="utf-8") as f:
        src = f.read()
    # Start from the English page without its switcher / hreflang block.
    src = re.sub(r"<!-- qwk-i18n:start -->.*?<!-- qwk-i18n:end -->\n?", "", src, flags=re.S)
    soup = BeautifulSoup(src, "html.parser")
    protect = protected_attrs(soup)

    for sel in spec.get("drop", []):
        found = soup.select(sel)
        if not found:
            sys.exit(f"{page}: drop selector matched nothing: {sel}")
        for el in found:
            el.decompose()

    soup.html["lang"] = "hi"

    # <title> and meta
    if soup.title and soup.title.string:
        v = tr(soup.title.string)
        if v:
            soup.title.string = v
    for m in soup.find_all("meta"):
        key = m.get("name") or m.get("property")
        if key in ("description", "twitter:title", "twitter:description", "og:title",
                   "og:description", "og:image:alt", "twitter:image:alt", "keywords"):
            if key == "keywords":
                if "keywords" in spec:
                    m["content"] = spec["keywords"]
                continue
            v = tr(m.get("content", ""))
            if v:
                m["content"] = plain(v)
        if key == "og:url":
            m["content"] = url_of(page, "hi")
        if key == "og:locale":
            m["content"] = "hi_IN"
    if not soup.find("meta", property="og:locale") and soup.find("meta", property="og:title"):
        t = soup.new_tag("meta", property="og:locale", content="hi_IN")
        soup.find("meta", property="og:title").insert_before(t)

    # visible text
    for kind, n in page_units(soup):
        if kind == "el":
            v = tr(inner(n))
            if v is not None:
                n.clear()
                for c in list(frag(v).contents):
                    n.append(c)
        else:
            s = str(n)
            v = tr(s)
            if v is not None:
                lead = s[: len(s) - len(s.lstrip())]
                trail = s[len(s.rstrip()):]
                n.replace_with(NavigableString(lead + plain(v) + trail if "<" in v else lead + v + trail))
    for t, a in attr_units(soup):
        if t[a] in protect.get(a, ()):
            continue  # a script finds this element by this attribute value
        v = tr(t[a])
        if v is not None:
            t[a] = plain(v)

    # JSON-LD
    jl_drop = set(spec.get("jsonld_drop_keys", []))

    def jl(v, parent_key=None):
        if isinstance(v, dict):
            out = {}
            for k, x in v.items():
                if k in jl_drop:
                    continue
                out[k] = x if k in JSONLD_SKIP_KEYS and k not in ("url", "@id", "item") else jl(x, k)
            if out.get("@type") in ("WebPage", "WebApplication", "SoftwareApplication", "FAQPage",
                                    "HowTo", "Article", "CollectionPage", "ItemList", "Dataset"):
                out["inLanguage"] = "hi"
            return out
        if isinstance(v, list):
            return [jl(x, parent_key) for x in v]
        if isinstance(v, str):
            if parent_key in ("url", "@id", "item"):
                return relink_url(v)
            if has_text(v) and not v.startswith("http"):
                r = tr(v)
                return plain(r) if r is not None else v
        return v

    for s in soup.find_all("script", type="application/ld+json"):
        data = json.loads(s.string)
        s.string = "\n" + json.dumps(jl(data), ensure_ascii=False, indent=2) + "\n"

    # inline scripts
    for old, new in spec.get("js", []):
        hits = 0
        for s in soup.find_all("script"):
            if s.get("src") or s.get("type") == "application/ld+json" or not s.string:
                continue
            if old in s.string:
                hits += s.string.count(old)
                s.string = s.string.replace(old, new)
        if not hits:
            sys.exit(f"{page}: js replacement not found: {old[:80]!r}")

    for k, v in spec.get("jsmap", {}).items():
        hits = 0
        for q in ("'", '"'):
            old, new = q + k + q, q + v + q
            for s_ in soup.find_all("script"):
                if s_.get("src") or s_.get("type") == "application/ld+json" or not s_.string:
                    continue
                if old in s_.string:
                    hits += 1
                    s_.string = s_.string.replace(old, new)
        if not hits:
            sys.exit(f"{page}: jsmap string not found: {k!r}")

    # links and resource paths
    for t in soup.find_all(True):
        for a in ("href", "src", "action", "poster", "data-src"):
            v = t.get(a)
            if isinstance(v, str):
                t[a] = relink(v, a == "href" and t.name == "a")
        if t.name == "link" and t.get("rel") == ["canonical"]:
            t["href"] = url_of(page, "hi")
        if t.name == "link" and "manifest" in (t.get("rel") or []):
            t["href"] = relink(t["href"], False)

    # head additions
    canon = soup.find("link", rel="canonical")
    canon.insert_after(frag("\n" + hreflang_tags(page)
                            + f'<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="">\n'
                            + f'<link href="{FONT_HREF}" rel="stylesheet">\n'
                            + f"<style>{SWITCH_CSS}{HI_FONT_CSS}</style>\n"))
    runtime = dict(common.get("runtime", {}))
    runtime.update(spec.get("runtime", {}))
    patterns = list(spec.get("patterns", [])) + list(common.get("patterns", []))
    skip = list(common.get("skip", [])) + list(spec.get("skip", []))
    dict_js = json.dumps({"s": runtime, "r": patterns, "skip": skip,
                          "keep": {a: sorted(v) for a, v in protect.items()}}, ensure_ascii=False,
                         separators=(",", ":"))
    first_script = soup.head.find("script")
    boot = frag(f"<script>window.QWK_I18N={dict_js};</script>\n"
                f'<script src="/js/qwk-i18n.js?v=1"></script>\n')
    if first_script:
        first_script.insert_before(boot)
    else:
        soup.head.append(boot)

    soup.body.insert(0, frag(switcher(page, "hi") + "\n"))

    html = str(soup)
    for old, new in spec.get("raw", []):
        if old not in html:
            sys.exit(f"{page}: raw replacement not found: {old[:80]!r}")
        html = html.replace(old, new)

    out = os.path.join(PUBLIC, "hi", page)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    html = html if html.lstrip().lower().startswith("<!doctype") else "<!DOCTYPE html>\n" + html
    old = open(out, encoding="utf-8").read() if os.path.exists(out) else None
    if old != html:
        CHANGED.add(page)
        with open(out, "w", encoding="utf-8") as f:
            f.write(html)

    leftover = leftover_english(BeautifulSoup(html, "html.parser"), spec, common)
    return missing, leftover


SELECTOR_ATTR = re.compile(r"""\[(title|aria-label|placeholder|alt)\s*=\s*\\?["']([^"'\\]+)""")


def protected_attrs(soup):
    """Attribute values that the page's own scripts use as selectors, e.g. [title="Undo"].
    Translating them would break those scripts, so they stay in English."""
    code = [s.string or "" for s in soup.find_all("script") if not s.get("src")]
    for s in soup.find_all("script", src=True):
        src = s["src"].split("?")[0]
        if src.startswith("/") and not src.startswith("//"):
            path = os.path.join(PUBLIC, src.lstrip("/"))
            if os.path.exists(path):
                with open(path, encoding="utf-8", errors="ignore") as f:
                    code.append(f.read())
    out = {}
    for c in code:
        for a, v in SELECTOR_ATTR.findall(c):
            out.setdefault(a, set()).add(v)
    return out


def leftover_english(soup, spec, common):
    """English words still visible on the built Hindi page (brand names allowed)."""
    allow = set(common.get("keep_words", [])) | set(spec.get("keep_words", []))
    left = []
    for kind, n in page_units(soup):
        el = n if kind == "el" else n.parent
        if el is not None and (el.get("data-no-i18n") is not None or el.find_parent(attrs={"data-no-i18n": True})):
            continue
        s = n.get_text() if kind == "el" else str(n)
        words = [w for w in re.findall(r"[A-Za-z][A-Za-z'’]+", s) if w not in allow]
        if words:
            left.append(norm(s)[:120])
    return left


HI_SET = set(PAGES)
CHANGED = set()


def relink_url(v):
    for p in PAGES:
        if v.rstrip("/") == url_of(p, "en").rstrip("/") or v == url_of(p, "en"):
            return url_of(p, "hi")
    return v


def relink(v, is_link):
    """Absolute paths for resources; Hindi pages link to each other."""
    if not v or v.startswith(("#", "data:", "mailto:", "tel:", "javascript:", "blob:", "{", "$")):
        return v
    if is_link:
        path = v
        for pre in (SITE, "https://www.qwikpdf.com"):
            if path.startswith(pre):
                path = path[len(pre):] or "/"
        if path.startswith("/") or not re.match(r"^[a-z]+:", path):
            p, _, frag_ = path.partition("#")
            p = p.lstrip("./").lstrip("/") if not p.startswith("/") else p.lstrip("/")
            target = "index.html" if p in ("", "index.html") else p
            if target in HI_SET:
                return url_of(target, "hi").replace(SITE, "") + (("#" + frag_) if frag_ else "")
    if re.match(r"^[a-z]+:", v) or v.startswith("//") or v.startswith("/"):
        return v
    return "/" + v.lstrip("./")


def update_sitemap():
    """List the Hindi pages in sitemap.xml. A page's lastmod changes only when its HTML did."""
    path = os.path.join(PUBLIC, "sitemap.xml")
    with open(path, encoding="utf-8") as f:
        sm = f.read()
    m = re.search(r"\n  <!-- qwk-i18n:start -->.*?<!-- qwk-i18n:end -->", sm, flags=re.S)
    previous = dict(re.findall(r"<loc>([^<]+)</loc>\s*<lastmod>([^<]+)</lastmod>", m.group(0))) if m else {}
    if m:
        sm = sm.replace(m.group(0), "")
    today = date.today().isoformat()
    block = ["\n  <!-- qwk-i18n:start -->"]
    for p in PAGES:
        loc = url_of(p, "hi")
        lastmod = today if (p in CHANGED or loc not in previous) else previous[loc]
        block.append(f"\n  <url>\n    <loc>{loc}</loc>\n    <lastmod>{lastmod}</lastmod>"
                     f"\n    <changefreq>weekly</changefreq>\n    <priority>0.8</priority>\n  </url>")
    block.append("\n  <!-- qwk-i18n:end -->")
    sm = sm.replace("\n</urlset>", "".join(block) + "\n</urlset>")
    with open(path, "w", encoding="utf-8") as f:
        f.write(sm)


def main():
    check = "--check" in sys.argv
    only = [a for a in sys.argv[1:] if a.endswith(".html")]
    common = load("common.json")
    bad = False
    for page in PAGES:
        if only and page not in only:
            continue
        missing, left = build_hindi(page, common, check)
        update_english(page)
        print(f"{page}: {len(missing)} missing, {len(left)} lines with English left")
        if check and (missing or left):
            bad = True
            for m in missing[:40]:
                print("   MISSING", m[:140])
            for m in left[:40]:
                print("   ENGLISH", m)
    if not only:
        update_sitemap()
    if bad:
        sys.exit(1)


if __name__ == "__main__":
    main()
