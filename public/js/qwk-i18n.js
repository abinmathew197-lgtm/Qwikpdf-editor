/* QwikPDF page translator (used on /hi/ pages only).
 *
 * The page's HTML is already translated at build time. This file translates the
 * text that the tool's scripts put on screen later (progress, toasts, alerts,
 * buttons that change label), using window.QWK_I18N built by
 * tools/i18n/build-hi-pages.py:
 *   s:    { "English": "Hindi" }       exact strings
 *   r:    [[ "regex", "replacement" ]] strings with numbers or names in them
 *   skip: [ "css selector" ]            never touched (PDF content, file names)
 *
 * Only whole strings that are in the dictionary change, so the PDF's own text
 * and anything a person types are left alone.
 */
(function () {
  'use strict';
  var D = window.QWK_I18N;
  if (!D) return;
  var S = D.s || {};
  var R = (D.r || []).map(function (p) { return [new RegExp('^' + p[0] + '$'), p[1]]; });
  var SKIP = ['script', 'style', 'textarea', 'code', 'pre', 'svg', '[contenteditable="true"]',
    '[contenteditable=""]', '[data-no-i18n]', '.textLayer', '.material-icons', '.material-icons-outlined']
    .concat(D.skip || []).join(',');
  var ATTRS = ['title', 'placeholder', 'aria-label', 'alt', 'data-tooltip'];
  var LETTER = /[A-Za-z]/;
  var KEEP = D.keep || {}; // attribute values the page's scripts use as selectors

  function tr(text) {
    if (!text || !LETTER.test(text)) return null;
    var key = text.replace(/\s+/g, ' ').trim();
    var out = Object.prototype.hasOwnProperty.call(S, key) ? S[key] : null;
    if (out === null) {
      for (var i = 0; i < R.length; i++) {
        if (R[i][0].test(key)) { out = key.replace(R[i][0], R[i][1]); break; }
      }
    }
    if (out === null || out === key) return null;
    var lead = text.match(/^\s*/)[0], trail = text.match(/\s*$/)[0];
    return lead + out + trail;
  }
  window.qwkT = function (s) { var t = tr(String(s)); return t === null ? s : t; };

  function skipped(el) {
    try { return !!(el && el.closest && el.closest(SKIP)); } catch (e) { return false; }
  }
  function doText(node) {
    var p = node.parentElement;
    if (!p || skipped(p)) return;
    var t = tr(node.nodeValue);
    if (t !== null) node.nodeValue = t;
  }
  function doAttrs(el) {
    if (skipped(el)) return;
    for (var i = 0; i < ATTRS.length; i++) {
      var v = el.getAttribute(ATTRS[i]);
      if (v && !(KEEP[ATTRS[i]] && KEEP[ATTRS[i]].indexOf(v) !== -1)) {
        var t = tr(v); if (t !== null) el.setAttribute(ATTRS[i], t);
      }
    }
    if (el.tagName === 'INPUT' && (el.type === 'button' || el.type === 'submit') && el.value) {
      var tv = tr(el.value); if (tv !== null) el.value = tv;
    }
  }
  function walk(root) {
    if (root.nodeType === 3) { doText(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 11) return;
    if (root.nodeType === 1) { if (skipped(root)) return; doAttrs(root); }
    var w = document.createTreeWalker(root, 5 /* elements + text */, null);
    var n;
    while ((n = w.nextNode())) {
      if (n.nodeType === 3) doText(n); else doAttrs(n);
    }
  }

  var mo = new MutationObserver(function (list) {
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (m.type === 'characterData') doText(m.target);
      else if (m.type === 'attributes') doAttrs(m.target);
      else for (var j = 0; j < m.addedNodes.length; j++) walk(m.addedNodes[j]);
    }
  });
  mo.observe(document.documentElement, {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ATTRS.concat(['value'])
  });
  if (document.body) walk(document.body);
  document.addEventListener('DOMContentLoaded', function () { walk(document.body); });

  function msg(m) {
    if (typeof m !== 'string') return m;
    var whole = tr(m);
    if (whole !== null) return whole;
    return m.split('\n').map(function (line) { var t = tr(line); return t === null ? line : t; }).join('\n');
  }
  var A = window.alert, C = window.confirm, P = window.prompt;
  window.alert = function (m) { return A.call(window, msg(m)); };
  window.confirm = function (m) { return C.call(window, msg(m)); };
  window.prompt = function (m, d) { return P.call(window, msg(m), d); };
})();
