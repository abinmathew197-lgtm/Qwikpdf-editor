#!/usr/bin/env python3
"""Make the link-preview pictures (og:image / twitter:image) and the root icons.

Link previews (WhatsApp, LinkedIn, X, Facebook, Bing) want a 1200x630 picture.
Every picture here is drawn from the QwikPDF logo (public/img/icons/icon-512x512.png)
and the Noto Sans fonts in public/fonts, so it can be rebuilt any time:

    python3 tools/make-preview-images.py

Needs Pillow (pip install pillow). Edit PREVIEWS to add or reword a picture.
"""
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUBLIC = os.path.join(ROOT, "public")
LOGO = os.path.join(PUBLIC, "img", "icons", "icon-512x512.png")
BOLD = os.path.join(PUBLIC, "fonts", "NotoSans-Bold.ttf")
REGULAR = os.path.join(PUBLIC, "fonts", "NotoSans-Regular.ttf")

TEAL = (1, 121, 111)
TEAL_DARK = (1, 95, 87)
WHITE = (255, 255, 255)
MINT = (207, 233, 230)

# path under public/ -> (headline, subline)
PREVIEWS = {
    "img/preview-image.png": ("Free PDF editor in your browser", "Edit text, merge, compress and sign. No upload, no sign-up."),
    "img/sample-pdf-preview.png": ("Sample PDF files by size and page count", "100 KB to 100 MB, 1 to 1000 pages. Free, made in your browser."),
    "img/pdf-merger-preview.png": ("Merge PDF files into one", "Free, no upload, no watermark, no daily limit."),
    "img/pdf-splitter-preview.png": ("Split a PDF and extract pages", "Pick pages or type ranges like 1-3, 5. Free, no upload."),
    "img/pdf-organizer-preview.png": ("Delete, reorder and rotate PDF pages", "Free, no upload, no watermark."),
    "img/pdf-metadata-editor-preview.png": ("Edit PDF metadata, even in batches", "Title, author, subject and keywords. No upload."),
    "img/pdf-viewer-windows-preview.png": ("Free PDF viewer for Windows 11 and 10", "Open and read PDFs fast. No account needed."),
    "img/pdf-editor-windows-preview.png": ("Free PDF editor for Windows 11 and 10", "Edit PDF text offline. No account needed."),
    "og-pdf-page-counter.png": ("Count pages in many PDFs at once", "Pages per file plus the total. Free, no upload."),
}

W, H = 1200, 630


def wrap(draw, text, font, width):
    words, lines, line = text.split(), [], ""
    for w in words:
        test = (line + " " + w).strip()
        if draw.textlength(test, font=font) <= width:
            line = test
        else:
            lines.append(line)
            line = w
    if line:
        lines.append(line)
    return lines


def preview(headline, subline):
    im = Image.new("RGB", (W, H), TEAL)
    d = ImageDraw.Draw(im)
    # soft diagonal stripes, like the page headers
    for x in range(-H, W, 36):
        d.line([(x, H), (x + H, 0)], fill=(9, 127, 117), width=2)
    d.rectangle([0, H - 84, W, H], fill=TEAL_DARK)

    # logo on a white card
    card = 300
    cx, cy = 80, (H - 84 - card) // 2
    d.rounded_rectangle([cx, cy, cx + card, cy + card], radius=40, fill=WHITE)
    logo = Image.open(LOGO).convert("RGBA").resize((236, 236), Image.LANCZOS)
    im.paste(logo, (cx + 32, cy + 32), logo)

    tx, tw = cx + card + 60, W - (cx + card + 60) - 70
    brand = ImageFont.truetype(BOLD, 40)
    d.text((tx, cy + 6), "QwikPDF", font=brand, fill=MINT)

    size = 64
    while True:
        hf = ImageFont.truetype(BOLD, size)
        lines = wrap(d, headline, hf, tw)
        if len(lines) <= 3 or size <= 44:
            break
        size -= 4
    y = cy + 66
    for ln in lines:
        d.text((tx, y), ln, font=hf, fill=WHITE)
        y += int(size * 1.18)
    sf = ImageFont.truetype(REGULAR, 30)
    y += 14
    for ln in wrap(d, subline, sf, tw):
        d.text((tx, y), ln, font=sf, fill=MINT)
        y += 42

    ff = ImageFont.truetype(BOLD, 30)
    d.text((80, H - 62), "qwikpdf.com", font=ff, fill=WHITE)
    note = ImageFont.truetype(REGULAR, 26)
    msg = "Your files stay on your device"
    d.text((W - 80 - d.textlength(msg, font=note), H - 58), msg, font=note, fill=MINT)
    return im


def main():
    for rel, (headline, subline) in PREVIEWS.items():
        out = os.path.join(PUBLIC, rel)
        preview(headline, subline).save(out, optimize=True)
        print("wrote", rel)

    logo = Image.open(LOGO).convert("RGBA")
    # Safari and iOS ask for /apple-touch-icon.png (180x180, no transparency)
    touch = Image.new("RGBA", (180, 180), WHITE)
    small = logo.resize((160, 160), Image.LANCZOS)
    touch.paste(small, (10, 10), small)
    touch.convert("RGB").save(os.path.join(PUBLIC, "apple-touch-icon.png"), optimize=True)
    print("wrote apple-touch-icon.png")
    # browsers and Bing ask for /favicon.ico
    logo.save(os.path.join(PUBLIC, "favicon.ico"), sizes=[(16, 16), (32, 32), (48, 48)])
    print("wrote favicon.ico")


if __name__ == "__main__":
    main()
