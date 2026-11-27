import type { ChatRequest } from "../domain/types.js";

export interface LexicalGuardResult {
  ok: boolean;
  reason: string;
}

const NUMBER_WORDS: Record<string, string> = {
  zero: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  ten: "10",
  eleven: "11",
  twelve: "12",
  thirteen: "13",
  fourteen: "14",
  fifteen: "15",
  sixteen: "16",
  seventeen: "17",
  eighteen: "18",
  nineteen: "19",
  twenty: "20",
  thirty: "30",
  forty: "40",
  fifty: "50",
  sixty: "60",
  seventy: "70",
  eighty: "80",
  ninety: "90",
  hundred: "100",
  thousand: "1000",
};

const TEMPORAL_CANON: Record<string, string> = {
  january: "jan",
  jan: "jan",
  february: "feb",
  feb: "feb",
  march: "mar",
  mar: "mar",
  april: "apr",
  apr: "apr",
  may: "may",
  june: "jun",
  jun: "jun",
  july: "jul",
  jul: "jul",
  august: "aug",
  aug: "aug",
  september: "sep",
  sept: "sep",
  sep: "sep",
  october: "oct",
  oct: "oct",
  november: "nov",
  nov: "nov",
  december: "dec",
  dec: "dec",
  q1: "q1",
  q2: "q2",
  q3: "q3",
  q4: "q4",
  monday: "mon",
  tuesday: "tue",
  wednesday: "wed",
  thursday: "thu",
  friday: "fri",
  saturday: "sat",
  sunday: "sun",
  hourly: "hourly",
  daily: "daily",
  weekly: "weekly",
  biweekly: "biweekly",
  monthly: "monthly",
  quarterly: "quarterly",
  annual: "annual",
  annually: "annual",
  yearly: "annual",
  today: "today",
  yesterday: "yesterday",
  tomorrow: "tomorrow",
};

const NEGATION_WORDS = new Set([
  "not",
  "never",
  "without",
  "no",
  "don't",
  "doesn't",
  "didn't",
  "won't",
  "can't",
  "cannot",
  "avoid",
  "except",
  "excluding",
]);

const CONSTRAINT_KEYWORDS = new Set([
  "formal",
  "informal",
  "casual",
  "concise",
  "brief",
  "detailed",
  "json",
  "yaml",
  "csv",
  "xml",
  "html",
  "markdown",
  "sql",
  "python",
  "javascript",
  "typescript",
  "rust",
  "golang",
  "java",
  "french",
  "spanish",
  "german",
  "dutch",
  "arabic",
  "chinese",
  "japanese",
  "english",
  "table",
  "bullet",
  "bullets",
  "beginner",
  "senior",
  "expert",
  "eli5",
  "kids",
  "executive",
  "gluten-free",
  "vegan",
  "vegetarian",
  "recursively",
  "direct",
  "cheapest",
  "deliver",
]);

const MULTI_WORD_CONSTRAINTS: readonly string[] = [
  "bread machine",
  "bullet points",
  "five-year-old",
  "one sentence",
  "full-time",
  "part-time",
  "next week",
];

/**
 * Extract the active user prompt text from a ChatRequest or a formatted
 * `promptText` string (`role: content\n...`).
 */
export function extractLatestUserText(input: ChatRequest | string): string {
  if (typeof input !== "string") {
    for (let i = input.messages.length - 1; i >= 0; i--) {
      const m = input.messages[i]!;
      if (m.role === "user") return m.content.trim();
    }
    const last = input.messages[input.messages.length - 1];
    return last ? last.content.trim() : "";
  }
  const lines = input.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (line.startsWith("user: ")) return line.slice(6).trim();
  }
  return input.trim();
}

function signature(items: Set<string>): string {
  return [...items].sort().join("|");
}

function numericTokens(lower: string): string {
  const out = new Set<string>();
  // Versions like 2.4.0 or v2.4.0
  for (const m of lower.matchAll(/\bv?\d+(?:\.\d+){1,3}\b/g)) {
    out.add(m[0].replace(/^v/, ""));
  }
  // Plain numbers / currency quantities (strip grouping commas like 1,250 -> 1250)
  const deComma = lower.replace(/(\d),(?=\d{3}\b)/g, "$1");
  for (const m of deComma.matchAll(/\b\d+(?:\.\d+)?\b/g)) {
    out.add(m[0]);
  }
  // Spelled-out cardinal numbers
  for (const m of lower.matchAll(/\b[a-z]+\b/g)) {
    const mapped = NUMBER_WORDS[m[0]];
    if (mapped !== undefined) out.add(mapped);
  }
  // Explicit currency symbols/codes
  for (const m of lower.matchAll(/([$€£]|\beur\b|\busd\b|\bgbp\b)/g)) {
    out.add(m[0] === "$" ? "usd" : m[0] === "€" ? "eur" : m[0] === "£" ? "gbp" : m[0]);
  }
  return signature(out);
}

function temporalTokens(lower: string): string {
  const out = new Set<string>();
  for (const m of lower.matchAll(/\b[a-z0-9]+\b/g)) {
    const mapped = TEMPORAL_CANON[m[0]];
    if (mapped !== undefined) out.add(mapped);
  }
  if (/\bnext week\b/.test(lower)) out.add("next_week");
  if (/\bthis week\b/.test(lower)) out.add("this_week");
  if (/\blast week\b/.test(lower)) out.add("last_week");
  const timeUnitMatches = lower.matchAll(/\b(?:\d+(?:\.\d+)?|zero|one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|sixty)\s+(days?|weeks?|months?|years?|hours?|minutes?|seconds?)\b/g);
  for (const m of timeUnitMatches) {
    out.add(m[1]!.replace(/s$/, ""));
  }
  return signature(out);
}

function negationTokens(lower: string): string {
  const out = new Set<string>();
  for (const m of lower.matchAll(/\b[a-z]+(?:'[a-z]+)?\b/g)) {
    if (NEGATION_WORDS.has(m[0])) out.add(m[0]);
  }
  return signature(out);
}

function constraintTokens(lower: string): string {
  const out = new Set<string>();
  for (const phrase of MULTI_WORD_CONSTRAINTS) {
    if (lower.includes(phrase)) out.add(phrase);
  }
  for (const m of lower.matchAll(/\b[a-z0-9]+(?:-[a-z0-9]+)*\b/g)) {
    if (CONSTRAINT_KEYWORDS.has(m[0])) out.add(m[0]);
  }
  if (/\bc\+\+/.test(lower)) out.add("c++");
  return signature(out);
}

/**
 * Answer-critical lexical guard for semantic cache hits.
 *
 * Embedding cosine alone confuses high-overlap near-misses (e.g. "30 seconds"
 * vs "60 seconds", "annual" vs "monthly", "JSON" vs "YAML", "with" vs
 * "without") with genuine paraphrases. This guard checks lightweight lexical
 * invariants so those false positives fail closed.
 */
export function checkLexicalCompatibility(cachedPrompt: string, queryPrompt: string): LexicalGuardResult {
  const a = extractLatestUserText(cachedPrompt).toLowerCase();
  const b = extractLatestUserText(queryPrompt).toLowerCase();
  if (!a || !b || a === b) return { ok: true, reason: "ok" };

  if (numericTokens(a) !== numericTokens(b)) {
    return { ok: false, reason: "numeric-mismatch" };
  }
  if (temporalTokens(a) !== temporalTokens(b)) {
    return { ok: false, reason: "temporal-mismatch" };
  }
  if (negationTokens(a) !== negationTokens(b)) {
    return { ok: false, reason: "negation-mismatch" };
  }
  if (constraintTokens(a) !== constraintTokens(b)) {
    return { ok: false, reason: "constraint-mismatch" };
  }
  return { ok: true, reason: "ok" };
}
