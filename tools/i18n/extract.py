"""Print the strings of a page that still need a Hindi translation (dev helper)."""
import json, re, sys, os
from bs4 import BeautifulSoup
sys.path.insert(0, os.path.dirname(__file__))
from units import page_units, attr_units, norm, inner, has_text

page = sys.argv[1]
root = os.path.join(os.path.dirname(__file__), "..", "..", "public")
src = re.sub(r"<!-- qwk-i18n:start -->.*?<!-- qwk-i18n:end -->\n?", "", open(os.path.join(root, page), encoding="utf-8").read(), flags=re.S)
soup = BeautifulSoup(src, "html.parser")
_sp = os.path.join(os.path.dirname(__file__), "hi", page.replace(".html", ".json"))
for _sel in (json.load(open(_sp, encoding="utf-8")).get("drop", []) if os.path.exists(_sp) else []):
    for _el in soup.select(_sel):
        _el.decompose()
cat = {}
for f in ("common.json", page.replace(".html", ".json")):
    p = os.path.join(os.path.dirname(__file__), "hi", f)
    if os.path.exists(p):
        cat.update(json.load(open(p, encoding="utf-8")).get("text", {}))
auto = {}
for k, v in cat.items():
    if "<" in k:
        auto[norm(BeautifulSoup(re.sub(r"<br\s*/?>", " ", k), "html.parser").get_text())] = 1

seen = []
def add(s):
    s = norm(s)
    if s and has_text(s) and s not in cat and s not in auto and s not in seen:
        seen.append(s)
add(soup.title.string or "")
for m in soup.find_all("meta"):
    if m.get("name") in ("description", "twitter:title", "twitter:description") or m.get("property") in ("og:title", "og:description", "og:image:alt"):
        add(m.get("content", ""))
for kind, n in page_units(soup):
    add(inner(n) if kind == "el" else str(n))
for t, a in attr_units(soup):
    add(t[a])
def jl(v):
    if isinstance(v, dict):
        for k, x in v.items():
            if k not in ("@context", "@type", "url", "@id", "image", "logo", "sameAs", "item", "applicationCategory", "operatingSystem", "priceCurrency", "price", "inLanguage", "datePublished", "dateModified", "contentUrl", "thumbnailUrl", "encodingFormat", "totalTime", "estimatedCost", "duration", "position"):
                jl(x)
    elif isinstance(v, list):
        for x in v: jl(x)
    elif isinstance(v, str) and has_text(v) and not v.startswith("http"):
        add(v)
for s in soup.find_all("script", type="application/ld+json"):
    try: jl(json.loads(s.string))
    except Exception as e: print("JSONLD ERR", e, file=sys.stderr)
print(json.dumps(seen, ensure_ascii=False, indent=1))
