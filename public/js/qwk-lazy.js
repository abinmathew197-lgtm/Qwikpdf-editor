/* QwikPDF lazy library loader.
 *
 * The home page used to load every PDF library (pdf.js, pdf-lib, jsPDF,
 * html2canvas, JSZip, FileSaver, Sortable, Tesseract, Firebase) on every
 * visit, about 2.2 MB of script, before anyone had picked a file.
 * This file loads each group only when a tool needs it:
 *
 *   edit   - pdf.js, pdf-lib, Sortable: opening or creating a PDF
 *   export - jsPDF, html2canvas, JSZip, FileSaver: downloads and conversions
 *   ocr    - Tesseract: recognising text on a scanned page
 *   db     - Firebase app + Firestore: sending feedback
 *
 * Ghostscript for the compress tool (16 MB from jsDelivr) also used to start
 * downloading on every visit; general2.js now exposes qwkWarmGS() instead and
 * it starts when someone reaches for the compress controls.
 *
 * Loading starts early when the visitor shows intent (hovering or pressing
 * the drop zone, dragging a file over the page, pressing a tool button), so
 * the libraries are usually ready by the time the file picker closes.
 * Each tool entry point awaits qwkLibs.gate(group) before it runs.
 */
(function () {
  "use strict";

  var GROUPS = {
    edit: ["/js/pdf.min.js", "/js/pdf-lib.min.js", "/js/Sortable.min.js"],
    export: [
      "/js/jspdf.umd.min.js",
      "/js/html2canvas.min.js",
      "/js/jszip.min.js",
      "/js/FileSaver.min.js",
    ],
    ocr: ["/js/tesseract.min.js"],
    db: ["/js/firebase-app.js", "/js/firebase-firestore.js"],
  };
  // Groups that must be ready before a group is used.
  var NEEDS = { export: ["edit"], ocr: ["edit"] };

  var scripts = {}; // src -> Promise
  var groups = {}; // name -> Promise
  var done = {}; // name -> true

  function loadScript(src) {
    if (!scripts[src]) {
      scripts[src] = new Promise(function (resolve, reject) {
        var s = document.createElement("script");
        s.src = src;
        s.async = true;
        s.onload = function () {
          resolve();
        };
        s.onerror = function () {
          delete scripts[src];
          s.remove();
          reject(new Error("Could not load " + src));
        };
        document.head.appendChild(s);
      });
    }
    return scripts[src];
  }

  function afterLoad(name) {
    if (name === "edit" && window.pdfjsLib) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = "/js/pdf.worker.min.js";
    }
  }

  function need(name) {
    if (!GROUPS[name]) return Promise.reject(new Error("Unknown group " + name));
    if (!groups[name]) {
      var deps = (NEEDS[name] || []).map(need);
      var own = GROUPS[name].map(loadScript);
      groups[name] = Promise.all(deps.concat(own)).then(
        function () {
          afterLoad(name);
          done[name] = true;
          if (name === "edit") idle(function () { need("export").catch(noop); });
        },
        function (err) {
          delete groups[name];
          throw err;
        }
      );
    }
    return groups[name];
  }

  function noop() {}

  function idle(fn) {
    if ("requestIdleCallback" in window) {
      window.requestIdleCallback(fn, { timeout: 4000 });
    } else {
      setTimeout(fn, 1500);
    }
  }

  // Used at the top of each tool entry point:
  //   if (!await qwkLibs.gate("edit")) return;
  // Shows the page's loader while libraries download, and a message if
  // they cannot be loaded (for example when the connection drops).
  function gate(name) {
    if (done[name]) return Promise.resolve(true);
    var shown = false;
    var timer = setTimeout(function () {
      if (typeof window.showLoader === "function") {
        shown = true;
        window.showLoader();
      }
    }, 150);
    return need(name).then(
      function () {
        clearTimeout(timer);
        if (shown && typeof window.hideLoader === "function") window.hideLoader();
        return true;
      },
      function (err) {
        clearTimeout(timer);
        if (shown && typeof window.hideLoader === "function") window.hideLoader();
        console.error("[QwikPDF] " + err.message);
        var msg = "Couldn't load the PDF tools. Check your connection and try again.";
        if (typeof window.showNotification === "function") window.showNotification(msg);
        else alert(msg);
        return false;
      }
    );
  }

  // Feedback form: Firebase loads only when someone sends feedback.
  var dbPromise = null;
  function db() {
    if (!dbPromise) {
      dbPromise = need("db").then(
        function () {
          if (!window.firebaseApp) {
            /* global firebaseConfig */
            window.firebaseApp = window.firebase.initializeApp(firebaseConfig);
          }
          if (!window.db) window.db = window.firebase.firestore();
          return window.db;
        },
        function (err) {
          dbPromise = null;
          throw err;
        }
      );
    }
    return dbPromise;
  }

  window.qwkLibs = {
    need: need,
    gate: gate,
    db: db,
    ready: function (name) {
      return !!done[name];
    },
  };

  // Start loading the editor libraries as soon as someone shows intent to
  // use a tool, so they are usually ready before a file is chosen.
  function warm() {
    need("edit").catch(noop);
  }
  function onIntent(el, events) {
    if (!el) return;
    events.forEach(function (ev) {
      el.addEventListener(ev, warm, { once: true, passive: true });
    });
  }
  function wireIntent() {
    onIntent(document.getElementById("dropZone"), [
      "pointerenter",
      "pointerdown",
      "touchstart",
      "focusin",
    ]);
    ["addPageBtn", "imageToPdfBtn", "pdfUpload"].forEach(function (id) {
      onIntent(document.getElementById(id), ["pointerdown", "touchstart", "focusin", "click"]);
    });
    window.addEventListener("dragenter", warm, { once: true, passive: true });

    // Ghostscript (compression) is a 16 MB download. It used to start on
    // every visit; now it starts when someone reaches for the compress tool.
    var gsTargets = [document.getElementById("compressionLevel")].concat(
      Array.prototype.slice.call(document.querySelectorAll('[onclick*="compressPDF"]'))
    );
    gsTargets.forEach(function (el) {
      if (!el) return;
      ["pointerenter", "pointerdown", "touchstart", "focusin"].forEach(function (ev) {
        el.addEventListener(
          ev,
          function () {
            if (typeof window.qwkWarmGS === "function") window.qwkWarmGS();
          },
          { once: true, passive: true }
        );
      });
    });
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", wireIntent);
  } else {
    wireIntent();
  }

  // Safety net: if some code path still reaches a library before it has
  // loaded, load everything and ask the visitor to try again instead of
  // failing silently.
  var LIB_NAMES = /\b(pdfjsLib|PDFLib|Sortable|jspdf|jsPDF|html2canvas|JSZip|saveAs|Tesseract|firebase)\b/;
  var rescuing = false;
  function rescue(err) {
    if (rescuing || !err || err.name !== "ReferenceError" && err.name !== "TypeError") return;
    if (!LIB_NAMES.test(String(err.message))) return;
    rescuing = true;
    console.warn("[QwikPDF] A tool ran before its library loaded:", err.message);
    Promise.all([need("export"), need("ocr")]).then(
      function () {
        rescuing = false;
        if (typeof window.hideLoader === "function") window.hideLoader();
        var msg = "The PDF tools have finished loading. Please try that again.";
        if (typeof window.showNotification === "function") window.showNotification(msg);
      },
      function () {
        rescuing = false;
      }
    );
  }
  window.addEventListener("error", function (e) {
    rescue(e.error);
  });
  window.addEventListener("unhandledrejection", function (e) {
    rescue(e.reason);
  });
})();
