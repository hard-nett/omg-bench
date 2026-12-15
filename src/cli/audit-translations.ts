#!/usr/bin/env tsx
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  getTranslationTarget,
  readTargetCatalog,
} from "../engine/targets";
import {
  DETECTOR_NAMES,
  buildLanguageProfile,
  countScripts,
  detectScript,
  detectStopword,
  detectTranslation,
  detectTrigram,
  expectedScriptsForLocale,
  normalizeForLanguage,
  toFinding,
  type DetectorName,
  type TranslationFinding,
} from "../suites/translation/language";

type Scope = "wallet-filter-info" | "all";

interface DictionaryEntry {
  locale: string;
  path: string;
  category?: string;
  label?: string;
  text: string;
}

interface AuditOptions {
  json: boolean;
  markdown: boolean;
  bench: boolean;
  strict: boolean;
  dictionaries: string;
  output?: string;
  reportsDir?: string;
  exportSamples?: string;
  samplesPerLocale: number;
  locales?: string[];
  scope: Scope;
  detector: DetectorName;
  threshold: number;
  reviewThreshold: number;
}

interface ModelSample {
  id: string;
  locale: string;
  path: string;
  category?: string;
  label: string;
  source: "exact-english" | "stale-english" | "localized";
  text: string;
  englishText?: string;
}

interface Sample {
  locale: string;
  path: string;
  text: string;
  englishText?: string;
  label: 0 | 1;
}

const parseThreshold = (value: string | undefined, flag: string, fallback: number) => {
  const parsed = Number(value ?? fallback);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new Error(`${flag} must be a number between 0 and 1`);
  }
  return parsed;
};

const parsePositiveInt = (
  value: string | undefined,
  flag: string,
  fallback: number,
) => {
  const parsed = Number(value ?? fallback);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${flag} must be a positive integer`);
  }
  return parsed;
};

const parseArgs = (argv: string[]): AuditOptions => {
  const args = new Set(argv);
  const valueAfter = (flag: string) => {
    const index = argv.indexOf(flag);
    return index > -1 ? argv[index + 1] : undefined;
  };
  const root = resolve(valueAfter("--root") ?? ".");
  const targetName = valueAfter("--target");
  const target = targetName
    ? getTranslationTarget(
        readTargetCatalog(
          resolve(
            valueAfter("--targets-config") ??
              fileURLToPath(new URL("../../config/targets.json", import.meta.url)),
          ),
        ),
        targetName,
      )
    : undefined;

  const explicitLocales = valueAfter("--locale")
    ?.split(",")
    .map((locale) => locale.trim())
    .filter(Boolean);
  const locales = explicitLocales?.length ? explicitLocales : target?.locales;

  const detector = (valueAfter("--detector") ?? "hybrid") as DetectorName;
  if (!DETECTOR_NAMES.includes(detector)) {
    throw new Error(
      `unknown detector ${JSON.stringify(detector)}; use ${DETECTOR_NAMES.join(", ")}`,
    );
  }

  const scope = (valueAfter("--scope") ??
    target?.scope ??
    "wallet-filter-info") as Scope;
  if (scope !== "wallet-filter-info" && scope !== "all") {
    throw new Error(
      `unknown scope ${JSON.stringify(scope)}; use wallet-filter-info or all`,
    );
  }

  const dictionaries = valueAfter("--dictionaries")
    ? resolve(valueAfter("--dictionaries")!)
    : target
      ? resolve(root, target.localesDir)
      : resolve("dictionaries");

  return {
    json: args.has("--json"),
    markdown: args.has("--markdown"),
    bench: args.has("--bench"),
    strict: args.has("--strict"),
    dictionaries,
    output: valueAfter("--output"),
    reportsDir: valueAfter("--reports-dir"),
    exportSamples: valueAfter("--export-samples"),
    samplesPerLocale: parsePositiveInt(
      valueAfter("--samples-per-locale"),
      "--samples-per-locale",
      5,
    ),
    locales: locales?.length ? [...locales] : undefined,
    scope,
    detector,
    threshold: parseThreshold(valueAfter("--threshold"), "--threshold", 0.8),
    reviewThreshold: parseThreshold(
      valueAfter("--review-threshold"),
      "--review-threshold",
      0.5,
    ),
  };
};

const printUsage = () => {
  console.log(`Usage: yarn audit:translations [options]

Audit translation definitions for likely untranslated English fallbacks.

Options:
  --target <name>        Use a target from config/targets.json
  --root <dir>           Checkout root for target paths (default: .)
  --targets-config <path> Target catalog (default: config/targets.json)
  --dictionaries <dir>   Locale directory (<locale>.json or <locale>/translation.json; default: ./dictionaries)
  --json                 Print machine-readable findings
  --markdown             Print a Markdown report
  --output <path>        Write the Markdown report to a file
  --reports-dir <dir>    Write per-locale Markdown reports with full definitions
  --locale <codes>       Comma-separated locale codes to include
  --scope <scope>        wallet-filter-info (default) or all dictionary strings
  --detector <name>      exact, script, stopword, trigram, or hybrid (default)
  --threshold <0..1>     English-fallback threshold (default 0.8)
  --review-threshold <0..1>  Review threshold (default 0.5)
  --bench                Compare detectors on current dictionary entries
  --export-samples <path>  Export labeled samples for external model benchmarks
  --samples-per-locale <n> Max samples per class per locale (default 5)
  --strict               Exit 1 when any entry is flagged as an English fallback
  --help                 Show this help
`);
};

const readDictionaries = (dictionariesDir: string) => {
  const dictionaries = new Map<string, unknown>();
  for (const entry of readdirSync(dictionariesDir, { withFileTypes: true }).sort(
    (left, right) => left.name.localeCompare(right.name),
  )) {
    if (entry.isFile() && entry.name.endsWith(".json")) {
      const locale = entry.name.replace(/\.json$/, "");
      dictionaries.set(
        locale,
        JSON.parse(readFileSync(join(dictionariesDir, entry.name), "utf8")),
      );
      continue;
    }
    if (!entry.isDirectory()) continue;
    const translationFile = join(
      dictionariesDir,
      entry.name,
      "translation.json",
    );
    try {
      dictionaries.set(
        entry.name,
        JSON.parse(readFileSync(translationFile, "utf8")),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
  }
  if (dictionaries.size === 0) {
    throw new Error(
      `no locale dictionaries found in ${dictionariesDir} (expected <locale>.json or <locale>/translation.json)`,
    );
  }
  return dictionaries;
};

const collectStrings = (
  value: unknown,
  path: string,
  out: Array<{ path: string; text: string }>,
) => {
  if (typeof value === "string") {
    if (value.trim()) out.push({ path, text: value });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectStrings(item, `${path}[${index}]`, out));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      collectStrings(child, path ? `${path}.${key}` : key, out);
    }
  }
};

const collectEntries = (
  locale: string,
  dictionary: any,
  scope: Scope,
): DictionaryEntry[] => {
  if (scope === "all") {
    const out: Array<{ path: string; text: string }> = [];
    collectStrings(dictionary, "", out);
    return out.map((entry) => ({ locale, ...entry }));
  }

  const items = dictionary?.wallets?.filterInfo?.items;
  if (!items || typeof items !== "object") return [];

  const entries: DictionaryEntry[] = [];
  for (const [category, definitions] of Object.entries(items)) {
    if (!definitions || typeof definitions !== "object") continue;
    for (const [label, text] of Object.entries(definitions)) {
      if (typeof text !== "string" || !text.trim()) continue;
      entries.push({
        locale,
        category,
        label,
        text,
        path: `wallets.filterInfo.items.${category}.${label}`,
      });
    }
  }
  return entries;
};

const entryKey = (entry: DictionaryEntry) => entry.path;

const isLikelyEnglishByScript = (locale: string, text: string) => {
  const expected = expectedScriptsForLocale(locale);
  if (expected.includes("Latin")) return false;
  const counts = countScripts(text);
  if (counts.totalLetters === 0) return false;
  const expectedLetters = expected.reduce(
    (total, script) => total + counts.counts[script],
    0,
  );
  return (
    counts.counts.Latin / counts.totalLetters >= 0.5 &&
    expectedLetters / counts.totalLetters <= 0.2
  );
};

const buildLocaleProfile = (
  locale: string,
  entries: DictionaryEntry[],
  englishByPath: Map<string, string>,
) => {
  const texts = entries
    .filter((entry) => {
      const english = englishByPath.get(entryKey(entry));
      if (!english) return true;
      if (normalizeForLanguage(entry.text) === normalizeForLanguage(english))
        return false;
      return !isLikelyEnglishByScript(locale, entry.text);
    })
    .map((entry) => entry.text);
  return buildLanguageProfile(locale, texts);
};

const loadAuditData = (options: AuditOptions) => {
  const dictionaries = readDictionaries(options.dictionaries);
  const english = dictionaries.get("en");
  if (!english) {
    throw new Error(
      `English dictionary (en) is required in ${options.dictionaries}`,
    );
  }

  const englishEntries = collectEntries("en", english, options.scope);
  const englishByPath = new Map(
    englishEntries.map((entry) => [entryKey(entry), entry.text]),
  );
  const englishProfile = buildLanguageProfile(
    "en",
    englishEntries.map((entry) => entry.text),
  );

  const locales = (options.locales ?? [...dictionaries.keys()])
    .filter((locale) => locale !== "en")
    .filter((locale) => dictionaries.has(locale));

  const localeData = locales.map((locale) => {
    const entries = collectEntries(locale, dictionaries.get(locale), options.scope).map(
      (entry) => ({
        ...entry,
        englishText: englishByPath.get(entryKey(entry)),
      }),
    );
    const profile = buildLocaleProfile(locale, entries, englishByPath);
    return { locale, entries, profile };
  });

  return { locales, localeData, englishProfile };
};

const buildFindings = (
  options: AuditOptions,
  data: ReturnType<typeof loadAuditData>,
) => {
  const findings: TranslationFinding[] = [];
  for (const { locale, entries, profile } of data.localeData) {
    for (const entry of entries) {
      findings.push(
        toFinding(
          {
            locale,
            text: entry.text,
            englishText: entry.englishText,
            profile,
            englishProfile: data.englishProfile,
            path: entry.path,
            category: entry.category,
            label: entry.label,
            threshold: options.threshold,
            reviewThreshold: options.reviewThreshold,
          },
          options.detector,
        ),
      );
    }
  }
  return findings;
};

const buildModelSamples = (
  options: AuditOptions,
  data: ReturnType<typeof loadAuditData>,
): ModelSample[] => {
  const findings = buildFindings(options, data);
  const buckets = new Map<
    string,
    {
      exact: ModelSample[];
      stale: ModelSample[];
      localized: ModelSample[];
    }
  >();

  for (const finding of findings) {
    const exact =
      finding.englishText !== undefined &&
      normalizeForLanguage(finding.text) ===
        normalizeForLanguage(finding.englishText);
    const source = exact
      ? "exact-english"
      : finding.verdict === "translated"
        ? "localized"
        : "stale-english";
    const bucket = buckets.get(finding.locale) ?? {
      exact: [],
      stale: [],
      localized: [],
    };
    const sample: ModelSample = {
      id: `${finding.locale}:${source}:${finding.path}`,
      locale: finding.locale,
      path: finding.path,
      category: finding.category,
      label: source === "localized" ? "0" : "1",
      source,
      text: finding.text,
      englishText: finding.englishText,
    };
    if (source === "exact-english") bucket.exact.push(sample);
    else if (source === "stale-english") bucket.stale.push(sample);
    else bucket.localized.push(sample);
    buckets.set(finding.locale, bucket);
  }

  const samples: ModelSample[] = [];
  for (const [, bucket] of [...buckets.entries()].sort()) {
    const exact = bucket.exact
      .sort((left, right) => left.path.localeCompare(right.path))
      .slice(0, options.samplesPerLocale);
    const stale = bucket.stale
      .sort((left, right) => left.path.localeCompare(right.path))
      .slice(0, Math.min(2, options.samplesPerLocale));
    const localized = bucket.localized
      .sort((left, right) => left.path.localeCompare(right.path))
      .slice(0, options.samplesPerLocale);
    samples.push(...exact, ...stale, ...localized);
  }
  return samples;
};

const summarize = (findings: TranslationFinding[]) => {
  const total = findings.length;
  const counts = {
    untranslated: 0,
    review: 0,
    translated: 0,
  };
  const byLocale = new Map<
    string,
    { total: number; untranslated: number; review: number; translated: number }
  >();

  for (const finding of findings) {
    counts[finding.verdict] += 1;
    const locale = byLocale.get(finding.locale) ?? {
      total: 0,
      untranslated: 0,
      review: 0,
      translated: 0,
    };
    locale.total += 1;
    locale[finding.verdict] += 1;
    byLocale.set(finding.locale, locale);
  }

  return { total, counts, byLocale };
};

const formatPercent = (value: number) => `${(value * 100).toFixed(0)}%`;

const fencedBlock = (text: string) => {
  let longestBackticks = 0;
  for (const match of text.matchAll(/`+/g)) {
    longestBackticks = Math.max(longestBackticks, match[0].length);
  }
  const fence = "`".repeat(Math.max(3, longestBackticks + 1));
  return `${fence}text\n${text}\n${fence}`;
};

const reportFileName = (locale: string) =>
  `${locale.replace(/[^a-zA-Z0-9._-]/g, "_")}.md`;

const renderLocaleReport = (
  options: AuditOptions,
  locale: string,
  findings: TranslationFinding[],
) => {
  const localeFindings = findings.filter((finding) => finding.locale === locale);
  const counts = {
    untranslated: 0,
    review: 0,
    translated: 0,
  };
  for (const finding of localeFindings) counts[finding.verdict] += 1;
  const flagged = localeFindings
    .filter((finding) => finding.verdict !== "translated")
    .sort(
      (left, right) =>
        (left.category ?? "").localeCompare(right.category ?? "") ||
        left.path.localeCompare(right.path),
    );

  const lines = [
    `# Translation definitions needing attention: \`${locale}\``,
    "",
    `Scope: \`${options.scope}\` · Detector: \`${options.detector}\` · Threshold: \`${options.threshold}\``,
    "",
    `- Total definitions: **${localeFindings.length}**`,
    `- English fallback candidates: **${counts.untranslated}**`,
    `- Review: **${counts.review}**`,
    `- Unflagged: **${counts.translated}**`,
    "",
    "> Heuristic candidates, not per-locale translation coverage. Treat Latin-script locale verdicts as lower-confidence review hints.",
    "",
  ];

  if (flagged.length === 0) {
    lines.push("No flagged definitions.", "");
    return lines.join("\n");
  }

  const byCategory = new Map<string, TranslationFinding[]>();
  for (const finding of flagged) {
    const category = finding.category ?? "Uncategorized";
    const entries = byCategory.get(category) ?? [];
    entries.push(finding);
    byCategory.set(category, entries);
  }

  for (const [category, entries] of [...byCategory.entries()].sort(
    ([left], [right]) => left.localeCompare(right),
  )) {
    lines.push(`## ${category} (${entries.length})`, "");
    for (const finding of entries) {
      const title =
        finding.label ?? finding.path.split(".").at(-1) ?? finding.path;
      lines.push(`### ${title}`, "");
      lines.push(`- Path: \`${finding.path}\``);
      lines.push(
        `- Verdict: \`${finding.verdict}\` (${formatPercent(finding.probability)})`,
      );
      lines.push(`- Reasons: ${finding.reasons.join("; ") || "—"}`);
      lines.push("");
      lines.push("**English definition**", "");
      lines.push(
        fencedBlock(finding.englishText ?? "(missing English definition)"),
        "",
      );
      lines.push(`**Current \`${locale}\` definition**`, "");
      lines.push(fencedBlock(finding.text), "");
    }
  }

  return lines.join("\n");
};

const writeLocaleReports = (
  options: AuditOptions,
  findings: TranslationFinding[],
  summary: ReturnType<typeof summarize>,
) => {
  const reportsDir = resolve(process.cwd(), options.reportsDir!);
  mkdirSync(reportsDir, { recursive: true });
  const locales = [...summary.byLocale.keys()].sort();
  const lines = [
    "# Translation audit reports",
    "",
    `Dictionaries: \`${options.dictionaries}\``,
    "",
    `Scope: \`${options.scope}\` · Detector: \`${options.detector}\` · Threshold: \`${options.threshold}\``,
    "",
    "| Locale | Total | English fallback candidates | Review | Unflagged | Report |",
    "| --- | ---: | ---: | ---: | ---: | --- |",
  ];
  for (const locale of locales) {
    const counts = summary.byLocale.get(locale)!;
    const fileName = reportFileName(locale);
    writeFileSync(
      join(reportsDir, fileName),
      renderLocaleReport(options, locale, findings),
    );
    lines.push(
      `| ${locale} | ${counts.total} | ${counts.untranslated} | ${counts.review} | ${counts.translated} | [${fileName}](./${fileName}) |`,
    );
  }
  lines.push("");
  writeFileSync(join(reportsDir, "index.md"), lines.join("\n"));
  console.error(`Wrote ${locales.length} locale reports to ${reportsDir}`);
};

const latinLocalesFrom = (locales: Iterable<string>) =>
  Array.from(locales)
    .filter((locale) => expectedScriptsForLocale(locale).includes("Latin"))
    .sort();

const printConsole = (
  options: AuditOptions,
  findings: TranslationFinding[],
  summary: ReturnType<typeof summarize>,
) => {
  console.log("Translation language audit");
  console.log(
    `Scope: ${options.scope}  Detector: ${options.detector}  Threshold: ${options.threshold}`,
  );
  console.log(
    `Scanned ${summary.total} entries across ${summary.byLocale.size} locales.`,
  );
  console.log(
    "Heuristic English-fallback candidates, not per-locale translation coverage:",
  );
  console.log(
    `  ${summary.counts.untranslated} fallback candidates, ${summary.counts.review} review, ${summary.counts.translated} unflagged.`,
  );
  const latinLocales = latinLocalesFrom(summary.byLocale.keys());
  if (latinLocales.length > 0) {
    console.log(
      `  Script checks add no signal for Latin-script locales; stopword/trigram verdicts for ${latinLocales.join(", ")} rely on dictionary-derived profiles.`,
    );
  }
  console.log("");

  for (const [locale, counts] of [...summary.byLocale.entries()].sort()) {
    console.log(
      `${locale}  total ${counts.total}  fallback ${counts.untranslated}  review ${counts.review}`,
    );
  }

  const flagged = findings
    .filter((finding) => finding.verdict !== "translated")
    .sort(
      (left, right) =>
        right.probability - left.probability ||
        left.locale.localeCompare(right.locale) ||
        left.path.localeCompare(right.path),
    );

  if (flagged.length === 0) return;

  console.log("");
  console.log("Flagged entries");
  for (const finding of flagged) {
    const context = [finding.category, finding.label].filter(Boolean).join(" / ");
    console.log(
      `  ${finding.locale} ${formatPercent(finding.probability)} ${finding.verdict} ${finding.path}${
        context ? ` (${context})` : ""
      }`,
    );
    console.log(`    ${finding.excerpt.replace(/\s+/g, " ")}`);
    console.log(`    reasons: ${finding.reasons.join("; ") || "none"}`);
  }
};

const renderMarkdown = (
  options: AuditOptions,
  findings: TranslationFinding[],
  summary: ReturnType<typeof summarize>,
) => {
  const latinLocales = latinLocalesFrom(summary.byLocale.keys());
  const latinLocaleList = latinLocales.map((locale) => `\`${locale}\``).join(", ");
  const lines = [
    "# Translation language audit",
    "",
    `Scope: \`${options.scope}\` · Detector: \`${options.detector}\` · Threshold: \`${options.threshold}\``,
    "",
    `Scanned **${summary.total}** entries across **${summary.byLocale.size}** locales.`,
    "",
    `Heuristic flags: **${summary.counts.untranslated}** likely English-fallback candidates (raw dictionary) and **${summary.counts.review}** review entries.`,
    "",
    "> These are candidate counts from a heuristic audit, not per-locale translation coverage. Do not cite aggregate fallback counts as coverage.",
    ">",
    `> Script checks cannot separate Latin-script locales.${latinLocales.length > 0 ? ` For ${latinLocaleList}, verdicts rely on small dictionary-derived stopword/trigram profiles, so treat them as lower-confidence review hints.` : ""}`,
    "",
    "## Summary by locale",
    "",
    "| Locale | Total | English fallback candidates | Review | Unflagged |",
    "| --- | ---: | ---: | ---: | ---: |",
    ...[...summary.byLocale.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(
        ([locale, counts]) =>
          `| ${locale} | ${counts.total} | ${counts.untranslated} | ${counts.review} | ${counts.translated} |`,
      ),
    "",
    "## Flagged entries",
    "",
  ];

  const flagged = findings
    .filter((finding) => finding.verdict !== "translated")
    .sort(
      (left, right) =>
        left.locale.localeCompare(right.locale) ||
        right.probability - left.probability ||
        left.path.localeCompare(right.path),
    );

  if (flagged.length === 0) {
    lines.push("No entries flagged.", "");
    return lines.join("\n");
  }

  lines.push(
    "| Locale | Probability | Verdict | Path | Context | Excerpt | Reasons |",
    "| --- | ---: | --- | --- | --- | --- | --- |",
  );
  for (const finding of flagged) {
    const context = [finding.category, finding.label].filter(Boolean).join(" / ");
    lines.push(
      `| ${finding.locale} | ${formatPercent(finding.probability)} | ${finding.verdict} | \`${finding.path}\` | ${
        context || "—"
      } | ${finding.excerpt.replace(/\|/g, "\\|").replace(/\s+/g, " ")} | ${
        finding.reasons.join("; ") || "—"
      } |`,
    );
  }
  lines.push("");
  return lines.join("\n");
};

const buildSamples = (data: ReturnType<typeof loadAuditData>): Sample[] => {
  const samples: Sample[] = [];
  for (const { locale, entries, profile } of data.localeData) {
    const expected = expectedScriptsForLocale(locale);
    const latinLocale = expected.includes("Latin");

    for (const entry of entries) {
      if (!entry.englishText) continue;
      const normalized = normalizeForLanguage(entry.text);
      const normalizedEnglish = normalizeForLanguage(entry.englishText);
      const script = detectScript({
        locale,
        text: entry.text,
        englishText: entry.englishText,
      });
      const stopword = detectStopword({
        locale,
        text: entry.text,
        englishText: entry.englishText,
        profile,
        englishProfile: data.englishProfile,
      });
      const trigram = detectTrigram({
        locale,
        text: entry.text,
        englishText: entry.englishText,
        profile,
        englishProfile: data.englishProfile,
      });

      const exact = normalized === normalizedEnglish;
      const englishLike =
        exact ||
        (!latinLocale && script.probability >= 0.8) ||
        (latinLocale &&
          stopword.probability >= 0.8 &&
          trigram.probability >= 0.8);
      const localized = latinLocale
        ? stopword.probability < 0.5 && trigram.probability < 0.5
        : script.probability < 0.2;

      if (englishLike) {
        samples.push({
          locale,
          path: entry.path,
          text: entry.text,
          englishText: entry.englishText,
          label: 1,
        });
      } else if (localized) {
        samples.push({
          locale,
          path: entry.path,
          text: entry.text,
          englishText: entry.englishText,
          label: 0,
        });
      }
    }
  }
  return samples;
};

const runBenchmark = (
  data: ReturnType<typeof loadAuditData>,
  samples: Sample[],
  threshold: number,
) => {
  console.log(
    "Detector benchmark (heuristic labels: exact/script/stopword+trigram English vs localized)",
  );
  console.log(
    "Hybrid combines these signals, so it is not an independent accuracy measure.",
  );
  console.log(
    `Samples: ${samples.length} (${samples.filter((s) => s.label === 1).length} positive, ${
      samples.filter((s) => s.label === 0).length
    } negative)`,
  );
  console.log("");
  console.log("detector     TP   FP   TN   FN  precision  recall     F1  flagged");

  const probabilitiesByDetector = new Map<DetectorName, Map<string, number>>();
  for (const detector of DETECTOR_NAMES) {
    let tp = 0;
    let fp = 0;
    let tn = 0;
    let fn = 0;
    let flagged = 0;
    const probabilities = new Map<string, number>();

    for (const sample of samples) {
      const localeData = data.localeData.find(
        (item) => item.locale === sample.locale,
      );
      if (!localeData) continue;
      const result = detectTranslation(
        {
          locale: sample.locale,
          text: sample.text,
          englishText: sample.englishText,
          profile: localeData.profile,
          englishProfile: data.englishProfile,
        },
        detector,
      );
      const key = `${sample.locale}\0${sample.path}\0${sample.label}`;
      probabilities.set(key, result.probability);
      const predicted = result.probability >= threshold;
      if (predicted) flagged += 1;
      if (sample.label === 1 && predicted) tp += 1;
      else if (sample.label === 1) fn += 1;
      else if (predicted) fp += 1;
      else tn += 1;
    }

    probabilitiesByDetector.set(detector, probabilities);
    const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
    const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
    const f1 =
      precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
    console.log(
      `${detector.padEnd(10)} ${String(tp).padStart(4)} ${String(fp).padStart(4)} ${String(
        tn,
      ).padStart(4)} ${String(fn).padStart(4)} ${precision.toFixed(3).padStart(10)} ${recall
        .toFixed(3)
        .padStart(7)} ${f1.toFixed(3).padStart(6)} ${String(flagged).padStart(8)}`,
    );
  }

  const hybrid = probabilitiesByDetector.get("hybrid");
  if (!hybrid) return;
  let drift = 0;
  for (const [key, hybridProbability] of hybrid) {
    const [locale] = key.split("\0");
    const latinLocale = expectedScriptsForLocale(locale).includes("Latin");
    for (const detector of DETECTOR_NAMES) {
      if (detector === "hybrid") continue;
      if (detector === "script" && latinLocale) continue;
      if (detector === "stopword" && !latinLocale) continue;
      const other = probabilitiesByDetector.get(detector)?.get(key) ?? 0;
      if (Math.abs(hybridProbability - other) >= 0.2) {
        drift += 1;
        break;
      }
    }
  }
  console.log("");
  console.log(
    `Applicable cross-detector drift vs hybrid: ${drift}/${hybrid.size} samples (${formatPercent(
      hybrid.size ? drift / hybrid.size : 0,
    )}) differ by 0.2 or more.`,
  );
};

const main = () => {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    printUsage();
    return;
  }
  const options = parseArgs(argv);
  const data = loadAuditData(options);

  if (options.exportSamples) {
    const samples = buildModelSamples(options, data);
    const outputPath = resolve(process.cwd(), options.exportSamples);
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(
      outputPath,
      JSON.stringify(
        {
          version: 1,
          scope: options.scope,
          detector: options.detector,
          threshold: options.threshold,
          samples,
        },
        null,
        2,
      ),
    );
    const bySource = new Map<string, number>();
    for (const sample of samples) {
      bySource.set(sample.source, (bySource.get(sample.source) ?? 0) + 1);
    }
    console.error(`Wrote ${samples.length} samples to ${outputPath}`);
    console.log(
      JSON.stringify(
        {
          total: samples.length,
          bySource: Object.fromEntries([...bySource.entries()].sort()),
        },
        null,
        2,
      ),
    );
    return;
  }

  const findings = buildFindings(options, data);
  const summary = summarize(findings);
  if (options.reportsDir) writeLocaleReports(options, findings, summary);

  if (options.bench) {
    runBenchmark(data, buildSamples(data), options.threshold);
    return;
  }

  const markdown = renderMarkdown(options, findings, summary);
  if (options.output) {
    const outputPath = resolve(process.cwd(), options.output);
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, markdown);
    console.error(`Wrote ${outputPath}`);
  }

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          summary: {
            ...summary,
            byLocale: Object.fromEntries(summary.byLocale),
          },
          findings,
        },
        null,
        2,
      ),
    );
  } else if (options.markdown) {
    console.log(markdown);
  } else {
    printConsole(options, findings, summary);
  }

  if (options.strict && summary.counts.untranslated > 0) process.exit(1);
};

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
