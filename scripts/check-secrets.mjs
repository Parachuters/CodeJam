import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const signatures = [
  { name: "OpenAI-style API key", pattern: /\b(?:sk|rk)-[A-Za-z0-9_-]{20,}\b/g },
  { name: "AWS access key", pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: "GitHub token", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  {
    name: "private key",
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
  },
];
const assignmentPattern =
  /^[+\-\s]*(?:export\s+)?(ARK_API_KEY|OPENAI_API_KEY|APP_AUTH_TOKEN)\s*=\s*["']?([^\s"'\\]+)/gim;
const placeholderPrefixes = [
  "replace-",
  "your-",
  "test",
  "a-strong-test-",
  "the-random-",
  "$",
  "[redacted]",
];
const placeholderValues = new Set([
  "...",
  "abc123",
  "key",
  "secret-that-must-not-appear-in-argv",
]);

function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || "git " + args.join(" ") + " failed");
  }
  return result.stdout;
}

function findingsIn(text) {
  const findings = [];
  for (const signature of signatures) {
    signature.pattern.lastIndex = 0;
    if (signature.pattern.test(text)) findings.push(signature.name);
  }
  assignmentPattern.lastIndex = 0;
  for (const match of text.matchAll(assignmentPattern)) {
    const value = match[2].toLowerCase();
    if (
      !placeholderValues.has(value) &&
      !placeholderPrefixes.some((prefix) => value.startsWith(prefix))
    ) {
      findings.push(match[1] + " assignment");
    }
  }
  return [...new Set(findings)];
}

const failures = [];
for (const file of git(["ls-files", "--cached", "--others", "--exclude-standard", "-z"])
  .split("\0")
  .filter(Boolean)) {
  const content = readFileSync(file);
  if (content.includes(0)) continue;
  for (const finding of findingsIn(content.toString("utf8"))) {
    failures.push(file + ": " + finding);
  }
}

const history = git(["log", "-p", "--all", "--pretty=format:"]);
for (const finding of findingsIn(history)) {
  failures.push("Git history: " + finding);
}

if (failures.length > 0) {
  console.error("Potential secrets detected (values intentionally omitted):");
  for (const failure of failures) console.error("- " + failure);
  process.exit(1);
}

console.log("Secret check passed for submission files and Git history.");
