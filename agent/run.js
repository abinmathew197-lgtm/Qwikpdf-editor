import Anthropic from "@anthropic-ai/sdk";
import fs from "node:fs";
import path from "node:path";

const SITE_DIR = "public";
const EXT = [".html", ".js", ".css", ".json", ".xml"];
const SKIP_DIRS = [".vscode", ".firebase", "node_modules"];
const SKIP_NAMES = ["test.js", "package.json", "package-lock.json"];
const MAX_FILES = 40;
const MAX_CHARS = 40000;

// Collect website files under public/, skipping minified libraries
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
  max_tokens: 8000,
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
and missing or incorrect canonical links. Do NOT change the design, wording
of headlines, or features.

Reply with ONLY valid JSON, no other text:
[{"file": "exact path from above", "content": "full new file content"}]
Return [] if nothing needs changing.`
  }],
});

let changes = [];
try {
  const text = msg.content[0].text.replace(/```json|```/g, "").trim();
  changes = JSON.parse(text);
} catch {
  console.log("Could not read Claude's reply. No changes made.");
  process.exit(0);
}

let applied = 0;
for (const c of changes) {
  // Only edit files the agent was shown, and only if the content looks valid
  if (!files.includes(c.file) || typeof c.content !== "string" || c.content.length < 10) {
    console.log(`Skipped: ${c.file}`);
    continue;
  }
  fs.writeFileSync(c.file, c.content);
  applied++;
}
console.log(`Applied ${applied} change(s).`);