import assert from "node:assert/strict";
import test from "node:test";
import {
  buildLanguageProfile,
  buildTrigrams,
  countScripts,
  detectExact,
  detectHybrid,
  detectScript,
  detectStopword,
  detectTrigram,
  expectedScriptsForLocale,
  normalizeForLanguage,
  toFinding,
} from "../src/suites/translation/language";

const englishTexts = [
  "The wallet supports sending and receiving Zcash privately with shielded transactions.",
  "This feature lets you view your transaction history and balance.",
  "You can use the wallet to make payments with shielded transactions.",
  "The address book saves the addresses you use most often for later payments.",
];

const spanishTexts = [
  "La cartera admite el envío y la recepción de Zcash de forma privada con transacciones blindadas.",
  "Esta función te permite ver el historial de transacciones y el saldo de tu cartera.",
  "Puedes usar la cartera para realizar pagos con transacciones blindadas.",
  "La libreta de direcciones guarda las direcciones que usas con más frecuencia para pagos posteriores.",
];

const latinLocale = "es";
const englishText = englishTexts[0];
const localizedText = spanishTexts[0];
const englishProfile = buildLanguageProfile("en", englishTexts);
const latinProfile = buildLanguageProfile(latinLocale, spanishTexts);
const nonLatinLocale = "ar";
const nonLatinText = "تدعم المحفظة إرسال واستقبال زيكاش بشكل خاص.";

test("derives expected scripts generically through Intl.Locale", () => {
  assert.deepEqual(expectedScriptsForLocale("ar"), ["Arabic"]);
  assert.deepEqual(expectedScriptsForLocale("ja"), ["Han", "Hiragana", "Katakana"]);
  assert.deepEqual(expectedScriptsForLocale("zh"), ["Han"]);
  assert.deepEqual(expectedScriptsForLocale("en"), ["Latin"]);
  assert.deepEqual(expectedScriptsForLocale("xx-not-a-locale"), ["Latin"]);
});

test("derives stopwords from the corpus instead of hardcoded locale tables", () => {
  assert.equal(buildLanguageProfile("de", []).stopwords.size, 0);
  assert.equal(buildLanguageProfile("xx", []).stopwords.size, 0);
  for (const word of ["the", "and", "with"]) {
    assert.ok(englishProfile.stopwords.has(word), `expected English stopword ${word}`);
  }
  assert.ok(latinProfile.stopwords.has("la"));
  assert.ok(latinProfile.stopwords.has("de"));
});

test("keeps domain nouns out of corpus-derived stopwords", () => {
  const texts = [
    "The token proposal is open for voting.",
    "The token holders can vote for this proposal.",
    "Token voting is open and the proposal is live.",
    "Vote on the token proposal with the wallet.",
  ];
  const profile = buildLanguageProfile("en", texts);
  assert.ok(profile.stopwords.has("the"));
  assert.ok(profile.stopwords.has("for"));
  assert.equal(profile.stopwords.has("token"), false);
  assert.equal(profile.stopwords.has("proposal"), false);
});

test("counts scripts and ignores punctuation", () => {
  const counts = countScripts(`Zcash — ${nonLatinText} 123`);
  assert.ok(counts.totalLetters > 0);
  assert.ok(counts.counts.Latin > 0);
  assert.ok(counts.counts.Arabic > 0);
});

test("normalizes markdown, urls, and punctuation", () => {
  assert.equal(
    normalizeForLanguage("**Wallet** – see [Viewing Keys](https://example.com) and `ZEC`."),
    "wallet see viewing keys and zec",
  );
});

test("flags an exact English definition", () => {
  const result = detectExact({
    locale: latinLocale,
    text: englishText,
    englishText,
  });
  assert.equal(result.exactEnglish, true);
  assert.equal(result.probability, 1);
});

test("flags Latin text in a non-Latin locale", () => {
  const result = detectScript({
    locale: nonLatinLocale,
    text: englishText,
    englishText,
  });
  assert.ok(result.probability >= 0.95);
  assert.ok(result.latinRatio > 0.9);
});

test("does not flag localized text in its own script", () => {
  const result = detectScript({
    locale: nonLatinLocale,
    text: nonLatinText,
  });
  assert.ok(result.probability < 0.2);
  assert.ok(result.scriptRatio > 0.9);
});

test("gets no script signal for any Latin-script locale", () => {
  for (const locale of ["de", "es", "fr", "yo", "ig", "ha", "ak", "ee", "sw"]) {
    const result = detectScript({
      locale,
      text: englishText,
      englishText,
    });
    assert.equal(result.probability, 0);
    assert.deepEqual(result.reasons, []);
  }
});

test("uses English function words to flag an English fallback", () => {
  const result = detectStopword({
    locale: latinLocale,
    text: englishText,
    englishText,
    profile: latinProfile,
    englishProfile,
  });
  assert.ok(result.probability > 0.8);
  assert.ok(result.englishStopwordRatio > result.localeStopwordRatio);
});

test("does not flag localized text as English", () => {
  const result = detectStopword({
    locale: latinLocale,
    text: localizedText,
    englishText,
    profile: latinProfile,
    englishProfile,
  });
  assert.ok(result.probability < 0.4);
  assert.ok(result.localeStopwordRatio > result.englishStopwordRatio);
});

test("compares character trigrams against English and locale profiles", () => {
  const englishResult = detectTrigram({
    locale: latinLocale,
    text: englishText,
    englishText,
    profile: latinProfile,
    englishProfile,
  });
  assert.ok(englishResult.englishSimilarity > englishResult.localeSimilarity);
  assert.ok(englishResult.probability > 0.7);

  const localizedResult = detectTrigram({
    locale: latinLocale,
    text: localizedText,
    englishText,
    profile: latinProfile,
    englishProfile,
  });
  assert.ok(localizedResult.localeSimilarity > localizedResult.englishSimilarity);
  assert.ok(localizedResult.probability < 0.4);
});

test("builds non-empty trigram maps", () => {
  const trigrams = buildTrigrams(englishText);
  assert.ok(trigrams.size > 20);
  assert.equal(trigrams.has(" th"), true);
});

test("combines detectors into a high-confidence finding", () => {
  const result = detectHybrid({
    locale: latinLocale,
    text: englishText,
    englishText,
    profile: latinProfile,
    englishProfile,
  });
  assert.ok(result.probability >= 0.8);

  const finding = toFinding(
    {
      locale: latinLocale,
      text: englishText,
      englishText,
      profile: latinProfile,
      englishProfile,
      path: "wallets.filterInfo.items.Features.Shielded Transactions",
      category: "Features",
      label: "Shielded Transactions",
    },
    "hybrid",
  );
  assert.equal(finding.verdict, "untranslated");
  assert.equal(finding.category, "Features");
});

test("leaves a translated entry unflagged", () => {
  const result = detectHybrid({
    locale: latinLocale,
    text: localizedText,
    englishText,
    profile: latinProfile,
    englishProfile,
  });
  assert.ok(result.probability < 0.5);
});

test("does not review a weak signal without supporting reasons", () => {
  const result = detectStopword({
    locale: latinLocale,
    text: "Zebra",
    englishText: "Zebra",
    profile: latinProfile,
    englishProfile,
  });
  assert.equal(result.probability, 0.5);
  assert.deepEqual(result.reasons, []);

  const finding = toFinding(
    {
      locale: latinLocale,
      text: "Zebra",
      englishText: "Zebra",
      profile: latinProfile,
      englishProfile,
      path: "wallets.filterInfo.items.Features.Zebra",
    },
    "stopword",
  );
  assert.equal(finding.verdict, "translated");
});