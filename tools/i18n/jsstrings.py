"""List English string literals in a page's inline scripts (dev helper)."""
import re, sys, os
from bs4 import BeautifulSoup
LIT = re.compile(r"""'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`""")
def lits(code):
    out = []
    for m in LIT.finditer(code):
        s = m.group(1) or m.group(2) or m.group(3) or ""
        if re.search(r"[A-Za-z]{3,}[^<>]*\s+[A-Za-z]{2,}", s) and not re.match(r"^[\w\-\s.#>:\[\]=\"'(),*]+$", s) or re.search(r"[A-Z][a-z]+[!.…]$", s):
            out.append(s)
    return out
if __name__ == "__main__":
    p = sys.argv[1]
    src = open(p, encoding="utf-8").read()
    if p.endswith(".html"):
        soup = BeautifulSoup(src, "html.parser")
        code = "\n".join(s.string or "" for s in soup.find_all("script") if not s.get("src") and s.get("type") != "application/ld+json")
    else:
        code = src
    seen = []
    for s in lits(code):
        if s not in seen: seen.append(s)
    for s in seen: print(repr(s)[:220])
