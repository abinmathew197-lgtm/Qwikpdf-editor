import Anthropic from "@anthropic-ai/sdk";
import fs from "node:fs";
import path from "node:path";

const SITE_DIR = "public";
const EXT = [".html", ".js", ".css", ".json", ".xml"];
const SKIP_DIRS = [".vscode", ".firebase", "node_modules"];
const SKIP_NAMES = ["test.js", "package.json", "package-lock.json"];
const MAX_FILES = 40;
const MAX_CHARS = 40000;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      walk(p, out);
    } else if (
      EXT.some(x => e.name.endsWith(x)) &&
      !e.name.includes(".min.") &&
      !SKIP_NAMES.includes(e.name)
    ) {
      out.push(p.split(path.sep).join("/"));
    }
  }
  return out;
}

const files = walk(SITE_DIR)
  .filter(f => fs.readFileSync(f, "utf8").length <= MAX_CHARS)
  .slice(0, MAX_FILES);

if (files.length === 0) {
  console.log("No files to check.");
  process.exit(0);
}

const code = files
  .map(f => `=== ${f} ===\n${fs.readFileSync(f, "utf8")}`)
  .join("\n\n");

const report = fs.existsSync("/tmp/audit.txt")
  ? fs.readFileSync("/tmp/audit.txt", "utf8")
  : "(no audit report)";

const client = new Anthropic(); // reads ANTHROPIC_API_KEY

const msg = await client.messages.create({
  model: "claude-haiku-5-5",
  max_tokens: 4000,
  messages: [{
    role: "user",
    content: `You maintain qwikpdf.com, a free browser-based PDF editor hosted on Firebase.
Files are processed in the user's browser. Never add code that uploads user files.

Dependency audit report:
${report}

Website files:
${code}

Find and fix ONLY clear problems: JavaScript bugs, security issues, broken
links, missing page titles or meta descriptions, missing image alt text,
and missing or incorrect canonical links. Do NOT change the design, the
wording of headlines, or features.

Reply with ONLY a JSON array, no other text. Each item is one small edit:
[{"file": "exact path from above", "find": "exact text currently in that file", "replace": "new text"}]

"find" must be copied exactly from the file, must appear only once in it,
and should be short (one line or a few lines).
Return [] if nothing needs changing.`
  }],
});

console.log(`Stop reason: ${msg.stop_reason}`);
const raw = msg.content.map(b => b.text || "").join("");

let edits = [];
try {
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  edits = JSON.parse(raw.slice(start, end + 1));
} catch {
  console.log("Could not read Claude's reply. Start of reply:");
  console.log(raw.slice(0, 300));
  process.exit(0);
}

let applied = 0;
for (const e of edits) {
  if (!files.includes(e.file) || typeof e.find !== "string" || typeof e.replace !== "string") {
    console.log(`Skipped (bad entry): ${e.file}`);
    continue;
  }
  const text = fs.readFileSync(e.file, "utf8");
  const count = text.split(e.find).length - 1;
  if (count !== 1) {
    console.log(`Skipped (text found ${count} times): ${e.file}`);
    continue;
  }
  fs.writeFileSync(e.file, text.replace(e.find, () => e.replace));
  applied++;
}
console.log(`Applied ${applied} change(s).`);