const maxStringLength = 2_000;
const maxArrayLength = 20;
const maxObjectKeys = 30;
const maxDepth = 4;

export function redactString(value: string, secrets: string[] = []): string {
  let redacted = value;
  for (const secret of secrets.filter((item) => item.length > 0)) {
    redacted = redacted.split(secret).join("[REDACTED]");
  }
  redacted = redacted
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, "Bearer [REDACTED]")
    .replace(
      /\b(ARK_API_KEY|OPENAI_API_KEY|AK|SK|password|token)=([^\s"'`]+)/gi,
      "$1=[REDACTED]",
    );
  return redacted.length > maxStringLength
    ? redacted.slice(0, maxStringLength) + "...[TRUNCATED]"
    : redacted;
}

export function redactValue(value: unknown, secrets: string[] = [], depth = 0): unknown {
  if (typeof value === "string") return redactString(value, secrets);
  if (
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (depth >= maxDepth) return "[TRUNCATED]";
  if (Array.isArray(value)) {
    const items = value
      .slice(0, maxArrayLength)
      .map((item) => redactValue(item, secrets, depth + 1));
    if (value.length > maxArrayLength) items.push("[TRUNCATED]");
    return items;
  }
  if (typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value).slice(0, maxObjectKeys)) {
      if (/secret|password|token|api[_-]?key|credential/i.test(key)) {
        output[key] = "[REDACTED]";
      } else {
        output[key] = redactValue(item, secrets, depth + 1);
      }
    }
    if (Object.keys(value).length > maxObjectKeys) {
      output.truncated = true;
    }
    return output;
  }
  return String(value);
}
