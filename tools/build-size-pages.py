#!/usr/bin/env python3
"""Build the "Compress PDF to <size>" pages from public/compress-pdf.html.

Each size page is the same compressor with a target size preselected
(<body data-target-kb="...">) and its own title, description, headings,
structured data and help text. Edit the tool in compress-pdf.html or the text
in SIZES below, then run:

    python3 tools/build-size-pages.py

and commit the regenerated public/compress-pdf-to-*.html files.
"""
import html
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUBLIC = os.path.join(ROOT, "public")
TEMPLATE = os.path.join(PUBLIC, "compress-pdf.html")
BASE = "https://qwikpdf.com/"

# Measured with Ghostscript on A4 colour scans made at 200 dpi (see the PR
# that added these pages). Real scans vary, so the copy says "about".
SIZES = [
    {
        "slug": "50kb", "kb": 50, "label": "50 KB",
        "who": "Some online application forms accept each document only if it is 50 KB or smaller. That is tight: it leaves room for about one scanned page.",
        "fits": [
            ("One scanned A4 page", "Fits at 72 dpi with stronger JPEG compression (about 49 KB in our test). Text stays readable."),
            ("Three scanned pages", "Usually doesn't fit. Our 3-page test reached about 51 KB at the lowest setting."),
            ("A typed document with no images", "Fits easily: a 40-page text-only PDF came to about 55 KB, and 5 pages to 9 KB."),
        ],
        "faq_extra": ("Can I compress a multi-page scan to 50 KB?",
                      "Rarely while keeping it readable. Each scanned page needs roughly 40–50 KB at 72 dpi. Keep only the pages the form asks for with Organize PDF, or scan in black and white, then compress again."),
    },
    {
        "slug": "100kb", "kb": 100, "label": "100 KB",
        "who": "Many job, exam and scholarship application portals limit each upload to 100 KB, often for ID proofs, certificates and mark sheets.",
        "fits": [
            ("One scanned A4 page", "Fits at 72 dpi (about 67 KB in our test), with clear, readable text."),
            ("Three scanned pages", "Fits at 50 dpi (about 88 KB). Check that small print is still readable."),
            ("A typed document with no images", "Fits easily; text and fonts take very little space."),
        ],
        "faq_extra": ("Why is my PDF still over 100 KB?",
                      "Either it has many scanned pages or most of its size is fonts and vector graphics, which compression can't shrink much. Remove pages you don't need, or split the PDF and upload each part separately."),
    },
    {
        "slug": "200kb", "kb": 200, "label": "200 KB",
        "who": "Many government, exam and university portals cap each upload at 200 KB. It's enough for a few scanned pages at good quality.",
        "fits": [
            ("One scanned A4 page", "Fits at 120 dpi (about 142 KB in our test), close to the original's quality."),
            ("Three scanned pages", "Fits at 72 dpi with stronger JPEG (about 195 KB)."),
            ("Ten scanned pages", "Only at the lowest setting (about 162 KB). Expect soft, harder-to-read text."),
        ],
        "faq_extra": ("Will compressing to 200 KB make my scan blurry?",
                      "For one to three pages, usually not: QwikPDF stops at the highest quality that fits. Only long scans need the low-resolution steps, and the result tells you when that happened."),
    },
    {
        "slug": "300kb", "kb": 300, "label": "300 KB",
        "who": "300 KB limits are common on admission, registration and e-filing forms that ask for a few supporting documents in one PDF.",
        "fits": [
            ("Three scanned pages", "Fits at 72 dpi (about 265 KB in our test) with clear text."),
            ("Ten scanned pages", "Fits at 50 dpi (about 289 KB). Check small print before you submit."),
            ("One scanned page", "Fits at 120 dpi or better, close to the original."),
        ],
        "faq_extra": ("How many pages can I fit in 300 KB?",
                      "In our tests, about three scanned A4 pages at good quality, or up to ten at reduced quality. Typed documents with no images fit hundreds of pages."),
    },
    {
        "slug": "500kb", "kb": 500, "label": "500 KB",
        "who": "500 KB is a common cap on insurance claim, HR onboarding and college portals, and a polite size for email attachments.",
        "fits": [
            ("Three scanned pages", "Fits at 96 dpi (about 409 KB in our test), sharp enough to read and print."),
            ("Ten scanned pages", "Fits at 60 dpi with stronger JPEG (about 420 KB)."),
            ("A report with photos", "Usually fits after photos are reduced to 96–120 dpi; text stays sharp."),
        ],
        "faq_extra": ("Is 500 KB enough for a multi-page document?",
                      "Yes for most typed documents and short scans. A ten-page scan fits at reduced image quality; for better quality, split it into two files."),
    },
    {
        "slug": "1mb", "kb": 1024, "label": "1 MB",
        "who": "1 MB limits show up on some visa, court and tax e-filing portals, learning platforms and email systems.",
        "fits": [
            ("Three scanned pages", "Fits at 120 dpi (about 611 KB in our test), near the original."),
            ("Ten scanned pages", "Fits at 72 dpi (about 879 KB) with clear text."),
            ("Presentations and reports with images", "Usually fit after images drop to 96–150 dpi."),
        ],
        "faq_extra": ("Will a PDF compressed to 1 MB still print well?",
                      "Text and vector graphics print perfectly at any size because they aren't changed. Photos and scans print well down to about 120 dpi; below that they look soft on paper."),
    },
    {
        "slug": "2mb", "kb": 2048, "label": "2 MB",
        "who": "2 MB is a typical cap on job portals, government e-services and support forms, and keeps files quick to share on WhatsApp or mobile data.",
        "fits": [
            ("Ten scanned pages", "Fits at 120 dpi (about 2.0 MB in our test), close to the original."),
            ("Thirty or more scanned pages", "Fits at 72 dpi or lower; check the result before you submit."),
            ("Image-heavy brochures", "Usually fit at 120–150 dpi with no visible loss on screen."),
        ],
        "faq_extra": ("My PDF is 10 MB. Can it really go under 2 MB?",
                      "Usually yes when the size comes from photos or scans, which is the common case. If the PDF is mostly fonts or vector drawings, it may not shrink that far; QwikPDF will tell you the smallest size it reached."),
    },
]

SHARED_FAQ = [
    ("Is my PDF uploaded to a server?",
     "No. The Ghostscript engine runs inside your browser, and your file is processed in your device's memory. It never leaves your device."),
    ("How does QwikPDF hit an exact size?",
     "It runs Ghostscript with the highest-quality settings first, then lowers image resolution and JPEG quality one step at a time, and keeps the first result that fits under your limit. Text, fonts and vector graphics are never turned into images, so they stay sharp and selectable."),
    ("What if my PDF can't get small enough?",
     "QwikPDF shows the smallest size it reached. Remove pages you don't need with Organize PDF, or split the file with Split PDF and compress each part."),
]


def esc(t):
    return html.escape(t, quote=True)


def block(s, name, new):
    pat = re.compile(r"<!-- %s:START[^>]*-->.*?<!-- %s:END -->" % (name, name), re.S)
    assert len(pat.findall(s)) == 1, name
    return pat.sub(lambda m: new, s, count=1)


def page(tpl, z):
    url = f"{BASE}compress-pdf-to-{z['slug']}.html"
    label = z["label"]
    title = f"Compress PDF to {label} Online Free – No Upload | QwikPDF"
    desc = (f"Reduce a PDF to under {label} in your browser. QwikPDF tries stronger settings step by step "
            f"until your file fits, keeps text sharp, and never uploads your PDF. Free, no sign-up.")
    faqs = [z["faq_extra"]] + SHARED_FAQ

    app = {
        "@context": "https://schema.org", "@type": "WebApplication",
        "name": f"Compress PDF to {label} – QwikPDF", "url": url, "description": desc,
        "applicationCategory": "UtilitiesApplication", "operatingSystem": "Any",
        "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"},
    }
    howto = {
        "@context": "https://schema.org", "@type": "HowTo",
        "name": f"How to compress a PDF to {label}",
        "step": [
            {"@type": "HowToStep", "name": "Add your PDF", "text": "Drop your PDF on the page or choose it from your device. It stays on your device."},
            {"@type": "HowToStep", "name": "Compress", "text": f"Press Compress PDF. The {label} target is already selected, and QwikPDF lowers image quality step by step until the file fits."},
            {"@type": "HowToStep", "name": "Download", "text": f"Download your PDF, now under {label}, and upload it where you need it."},
        ],
    }
    faq = {
        "@context": "https://schema.org", "@type": "FAQPage",
        "mainEntity": [{"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in faqs],
    }
    crumbs = {
        "@context": "https://schema.org", "@type": "BreadcrumbList",
        "itemListElement": [
            {"@type": "ListItem", "position": 1, "name": "QwikPDF", "item": BASE},
            {"@type": "ListItem", "position": 2, "name": "Compress PDF", "item": f"{BASE}compress-pdf.html"},
            {"@type": "ListItem", "position": 3, "name": f"Compress PDF to {label}", "item": url},
        ],
    }
    ld = lambda o: '<script type="application/ld+json">\n' + json.dumps(o, ensure_ascii=False, indent=2) + "\n</script>"

    seo = f"""<!-- SEO:START (generated by tools/build-size-pages.py; edit SIZES there) -->
<title>{esc(title)}</title>
<meta name="description" content="{esc(desc)}">
<meta name="robots" content="index, follow">
<link rel="canonical" href="{url}">

<meta property="og:title" content="{esc(f'Compress PDF to {label} – Free, No Upload')}">
<meta property="og:description" content="{esc(desc)}">
<meta property="og:type" content="website">
<meta property="og:url" content="{url}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{esc(f'Compress PDF to {label} – Free, No Upload')}">
<meta name="twitter:description" content="{esc(desc)}">
<meta name="theme-color" content="#01796f">
<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-8286365916156969"
    crossorigin="anonymous"></script>
{ld(app)}
{ld(howto)}
{ld(faq)}
<!-- SEO:END -->"""

    crumb = f"<!-- CRUMB:START -->\n{ld(crumbs)}\n<!-- CRUMB:END -->"

    hero = f"""<!-- HERO:START -->
<nav class="crumb-bar" aria-label="Breadcrumb"><a href="https://qwikpdf.com/">QwikPDF</a><span>/</span><a href="https://qwikpdf.com/compress-pdf.html">Compress PDF</a><span>/</span><span style="color:rgba(255,255,255,.92)">Compress PDF to {esc(label)}</span></nav>


<header>
  <div class="h-inner">
    <a class="back-link" href="https://qwikpdf.com/"><svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M7.5 2L3 6l4.5 4" stroke="white" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>All Free PDF Tools on QwikPDF</a>
    <h1>Compress PDF to <em>{esc(label)}</em></h1>
    <p>Get your PDF under {esc(label)} for any upload form. Text stays sharp, and your file never leaves your device.</p>
<!-- HERO:END -->"""

    fits = "\n".join(
        f'      <div class="use"><h3>{esc(h)}</h3><p>{esc(p)}</p></div>' for h, p in z["fits"])
    faq_html = "\n".join(
        f"""      <div class="faq-item">
        <div class="faq-q" data-faq>{esc(q)}<svg class="faq-chev" width="16" height="16" fill="none" viewBox="0 0 16 16"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
        <div class="faq-a">{esc(a)}</div>
      </div>""" for q, a in faqs)

    content = f"""<!-- CONTENT:START -->
  <section class="section">
    <h2 class="sec-title">How to Compress a PDF to {esc(label)}</h2>
    <p class="sec-sub">{esc(z['who'])}</p>
    <div class="steps">
      <div class="step-card"><div class="s-num">01</div><h3>Add Your PDF</h3><p>Drop your PDF on the page or press <strong>Select PDF File</strong>. It's read in your browser and never uploaded.</p></div>
      <div class="step-card"><div class="s-num">02</div><h3>Press Compress</h3><p>The <strong>{esc(label)}</strong> target is already selected. QwikPDF tries higher quality first and lowers image quality one step at a time until your file fits.</p></div>
      <div class="step-card"><div class="s-num">03</div><h3>Download</h3><p>Download the PDF, now under {esc(label)}. If it can't get that small, you'll see the smallest size reached and how to get the rest of the way.</p></div>
    </div>
  </section>

  <section class="section">
    <h2 class="sec-title">What Fits in {esc(label)}</h2>
    <p class="sec-sub">Measured with A4 colour scans made at 200 dpi. Your results depend on your scan.</p>
    <div class="use-grid">
{fits}
    </div>
  </section>

  <section class="section">
    <h2 class="sec-title">If Your PDF Won't Go Under {esc(label)}</h2>
    <div class="use-grid">
      <div class="use"><h3>Remove extra pages</h3><p>Blank pages, covers and duplicates add size. Delete them with <a href="https://qwikpdf.com/pdf-organizer.html">Organize PDF</a>, then compress again.</p></div>
      <div class="use"><h3>Split the PDF</h3><p>If the form takes several files, use <a href="https://qwikpdf.com/pdf-splitter.html">Split PDF</a> and compress each part to {esc(label)}.</p></div>
      <div class="use"><h3>Rescan in black and white</h3><p>Grayscale or black-and-white scans are several times smaller than colour ones at the same resolution.</p></div>
    </div>
  </section>

  <section class="section">
    <h2 class="sec-title">Frequently Asked Questions</h2>
    <p class="sec-sub">Compressing a PDF to {esc(label)}.</p>
    <div class="faq-list">
{faq_html}
    </div>
  </section>
<!-- CONTENT:END -->"""

    out = tpl
    out = block(out, "SEO", seo)
    out = block(out, "CRUMB", crumb)
    out = block(out, "HERO", hero)
    out = block(out, "CONTENT", content)
    assert out.count("<body>") == 1
    out = out.replace("<body>", f'<body data-target-kb="{z["kb"]}">', 1)
    # mark this page in the size links
    link = f'<a href="{url}">'
    assert out.count(link) == 1, link
    out = out.replace(link, f'<a href="{url}" aria-current="page">', 1)
    return out


def main():
    tpl = open(TEMPLATE, encoding="utf-8").read()
    for z in SIZES:
        path = os.path.join(PUBLIC, f"compress-pdf-to-{z['slug']}.html")
        with open(path, "w", encoding="utf-8") as f:
            f.write(page(tpl, z))
        print("wrote", os.path.relpath(path, ROOT))


if __name__ == "__main__":
    main()
