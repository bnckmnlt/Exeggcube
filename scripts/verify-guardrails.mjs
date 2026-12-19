#!/usr/bin/env node
// Repo guardrails: blocks sensitive tracked files, leaked credentials, personal host identifiers,
// invalid <button><div...> phrasing markup, dot/bullet UI separators, and CSS bundle regressions.
// Modes:
//   node scripts/verify-guardrails.mjs              (index + tracked working tree)
//   node scripts/verify-guardrails.mjs --history    (also scans full `git log --all -p`)
//   node scripts/verify-guardrails.mjs --check-dist (also enforces dist/assets CSS size budget)
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";

const argsSet = new Set(process.argv.slice(2));
const checkHistory = argsSet.has("--history");
const checkDist = argsSet.has("--check-dist");
const MAX_CSS_BYTES = 260 * 1024;

const gitList = (args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter(Boolean);

const trackedFiles = gitList(["ls-files", "-z"]);
const stagedFiles = new Set(gitList(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]));
const allCandidatePaths = Array.from(new Set([...trackedFiles, ...stagedFiles]));

const FORBIDDEN = [
  (f) => basename(f) === ".env" || (basename(f).startsWith(".env.") && basename(f) !== ".env.example"),
  (f) => /\.(pem|key|p12|pfx|sig|jks|keystore|kdbx)$/i.test(f),
  (f) => /^(id_rsa|id_ed25519|id_ecdsa|id_dsa)(\.|$)/i.test(basename(f)),
  (f) =>
    [".npmrc", ".pypirc", ".netrc", "auth.json", "credentials.json", "cookies.txt"].includes(
      basename(f).toLowerCase()
    ),
  (f) => /^client_secret.*\.json$/i.test(basename(f)),
  (f) => f.startsWith(".serena/") || f.startsWith(".design/"),
  (f) => ["AGENTS.md", "CLAUDE.md", "GEMINI.md"].includes(basename(f)),
];

const SECRETS = [
  /sk-ant-[A-Za-z0-9_-]{20,}/,
  /sk-proj-[A-Za-z0-9_-]{20,}/,
  /sk-svcacct-[A-Za-z0-9_-]{20,}/,
  /sk_live_[A-Za-z0-9]{20,}/,
  /rk_live_[A-Za-z0-9]{20,}/,
  /gh[pous]_[A-Za-z0-9]{30,}/,
  /github_pat_[A-Za-z0-9_]{30,}/,
  /glpat-[A-Za-z0-9_-]{20,}/,
  /xox[baprs]-[A-Za-z0-9-]{20,}/,
  /(?:AKIA|ASIA)[0-9A-Z]{16}/,
  /AIza[0-9A-Za-z_-]{35}/,
  /ya29\.[0-9A-Za-z_-]{20,}/,
  /1\/\/0[0-9A-Za-z_-]{24,}/,
  /npm_[A-Za-z0-9]{30,}/,
  /pypi-[A-Za-z0-9_-]{30,}/,
  /eyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/,
  /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----/,
];

// SHA-256 digests of lowercased personal host tokens (keeps raw identifiers out of repository history)
const BANNED_TOKEN_SHA256 = new Set([
  "68ca9b7789504e1e7dcc53eadc96c139a1e8dab8a2cf96b4f944ec065a71efe7",
  "abbecb443c6b4e219640d4c3a0d09bce9b0d2cac348150cd759c845021be34c0",
]);

const BINARY_EXT = new Set([
  ".png",
  ".ico",
  ".icns",
  ".woff",
  ".woff2",
  ".lock",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
]);

const DOT_SEPARATOR_RE = /\u00b7|\u2022|\u2219|\u22c5|&middot;|&bull;/;
const BUTTON_BLOCK_DIV_RE = /<button\b[\s\S]*?<\/button>/g;

function scanTextContent(label, text, problems, isFrontendSource = false, isTsx = false) {
  if (text.includes("\0")) return;
  const lines = text.split("\n");
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    for (const re of SECRETS) {
      if (re.test(line)) {
        problems.push(`${label}:${idx + 1} matches ${re}`);
      }
    }
    if (isFrontendSource && DOT_SEPARATOR_RE.test(line)) {
      problems.push(`${label}:${idx + 1} contains banned dot/bullet text separator`);
    }
    const words = line.match(/[A-Za-z0-9]{8,24}/g);
    if (words) {
      for (const word of words) {
        const digest = createHash("sha256").update(word.toLowerCase()).digest("hex");
        if (BANNED_TOKEN_SHA256.has(digest)) {
          problems.push(`${label}:${idx + 1} contains disallowed personal host identifier`);
        }
      }
    }
  }
  if (isTsx) {
    const buttonBlocks = text.match(BUTTON_BLOCK_DIV_RE) ?? [];
    for (const block of buttonBlocks) {
      if (/<div\b/.test(block)) {
        problems.push(`${label} nests block <div> inside <button> (use <span> phrasing elements)`);
        break;
      }
    }
  }
}

const problems = [];
for (const f of allCandidatePaths) {
  if (FORBIDDEN.some((test) => test(f))) {
    problems.push(`forbidden tracked file: ${f}`);
  }
  if (BINARY_EXT.has(extname(f).toLowerCase())) continue;

  const isFrontendSource = f.startsWith("src/");
  const isTsx = isFrontendSource && f.endsWith(".tsx") && !f.endsWith(".test.tsx");

  if (stagedFiles.has(f)) {
    try {
      const stagedBlob = execFileSync("git", ["show", `:${f}`], {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      });
      scanTextContent(`${f} (staged)`, stagedBlob, problems, isFrontendSource, isTsx);
    } catch {
      // Unreadable or binary blob
    }
  }

  try {
    const diskText = readFileSync(f, "utf8");
    scanTextContent(f, diskText, problems, isFrontendSource, isTsx);
  } catch {
    // Deleted in working tree before staging removal
  }
}

if (checkHistory) {
  const historyText = execFileSync("git", ["log", "--all", "--format=%H %an <%ae>%n%B", "-p"], {
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });
  scanTextContent("git-history", historyText, problems, false, false);
}

if (checkDist) {
  const assetsDir = join("dist", "assets");
  if (!existsSync(assetsDir)) {
    problems.push("dist/assets not found for --check-dist (run `npm run build` first)");
  } else {
    for (const entry of readdirSync(assetsDir)) {
      if (!entry.endsWith(".css")) continue;
      const bytes = statSync(join(assetsDir, entry)).size;
      if (bytes > MAX_CSS_BYTES) {
        problems.push(
          `dist/assets/${entry} is ${Math.round(bytes / 1024)} KB (exceeds ${Math.round(MAX_CSS_BYTES / 1024)} KB CSS budget)`
        );
      }
    }
  }
}

if (problems.length > 0) {
  console.error("verify-guardrails: FAILED\n" + problems.map((p) => `  ${p}`).join("\n"));
  process.exit(1);
}
console.log(
  `verify-guardrails: ok (${allCandidatePaths.length} tracked files${checkHistory ? ", full git history clean" : ""}${checkDist ? ", dist budgets ok" : ""})`
);
