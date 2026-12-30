"""Shared helpers: find the translatable units of a QwikPDF page."""
import re
from bs4 import BeautifulSoup, NavigableString, Comment, Tag

SKIP = {"script", "style", "noscript", "svg", "template", "code", "pre", "textarea", "math"}
BLOCKS = {"p", "div", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead",
          "tbody", "tr", "td", "th", "section", "article", "header", "footer", "nav", "form",
          "details", "summary", "dl", "dt", "dd", "figure", "figcaption", "select", "option",
          "main", "aside", "blockquote", "label", "button", "br-block", "fieldset", "legend"}
NOINLINE = {"svg", "img", "input", "select", "textarea", "canvas", "i", "video", "iframe", "picture"}
ATTRS = ("title", "alt", "placeholder", "aria-label", "data-tooltip", "data-title")
LETTERS = re.compile(r"[A-Za-z]{2,}")
WS = re.compile(r"\s+")


def norm(s):
    return WS.sub(" ", s).strip()


def has_text(s):
    return bool(LETTERS.search(s))


def inner(tag):
    return "".join(str(c) for c in tag.contents)


def walk(el, units):
    """Collect (kind, node) units. kind: 'el' (inner HTML) or 'txt' (text node)."""
    for child in list(el.children):
        if isinstance(child, Comment):
            continue
        if isinstance(child, NavigableString):
            if has_text(str(child)):
                units.append(("txt", child))
            continue
        if not isinstance(child, Tag) or child.name in SKIP:
            continue
        has_block = any(isinstance(d, Tag) and d.name in BLOCKS for d in child.descendants)
        has_noinline = any(isinstance(d, Tag) and d.name in NOINLINE for d in child.descendants)
        if child.name in BLOCKS or child.name in ("a", "span", "strong", "em", "b", "small"):
            if not has_block and not has_noinline and has_text(child.get_text()):
                units.append(("el", child))
                continue
        walk(child, units)


def page_units(soup):
    units = []
    walk(soup.body, units)
    return units


def attr_units(soup):
    out = []
    for t in soup.find_all(True):
        if t.name in ("script", "style"):
            continue
        for a in ATTRS:
            v = t.get(a)
            if isinstance(v, str) and has_text(v):
                out.append((t, a))
        if t.name == "input" and t.get("type") in ("button", "submit") and has_text(t.get("value", "")):
            out.append((t, "value"))
    return out
