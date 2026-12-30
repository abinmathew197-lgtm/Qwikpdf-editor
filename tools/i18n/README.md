# Hindi pages (`public/hi/`)

The Hindi pages are generated from the English pages, so the tools underneath stay the same.
Don't edit `public/hi/*.html` by hand: change the English page or the translation file, then rebuild.

```
python3 tools/i18n/build-hi-pages.py --check
```

- `tools/i18n/hi/<page>.json` holds one page's Hindi text; `common.json` holds text shared by many pages.
- `--check` fails if any English text on a Hindi page has no translation. `python3 tools/i18n/extract.py <page>.html` lists what is missing.
- The build also adds the hreflang tags and the English/हिन्दी switcher to the English pages, and the Hindi URLs to `sitemap.xml`.
- `public/js/qwk-i18n.js` translates the messages the tools show while they run (progress, toasts, alerts). It only swaps whole strings listed in the page's dictionary and never touches PDF content, text being edited, or file names.
- Text that a script also draws into a PDF must stay English in the script (pdf-lib's standard fonts can't draw Devanagari). Translate it in `runtime` instead, or wrap it with `qwkT()` where it is only shown on screen.

When an English page changes, rerun the build so its Hindi copy picks up the change.
