# omg-bench

Reusable benchmarking harness built on the pinned [OMG](https://github.com/bokuweb/omg) decision-model runtime. The first suite is ZecHub's translation-language audit and model benchmark for `zechub-wiki` dictionaries.

This lives in its own repo so content repositories stay lean: no vendored WASM, model-runner dependencies, or language heuristics are committed into `zechub-wiki`.

## Design

- **Engine (`src/engine/`)** — generic OMG choice-decision runtime + model catalog plumbing + binary classification/agreement metrics. Suites pass arbitrary questions (`ChoiceQuestionSpec`), not language-specific logic.
- **Suites (`src/suites/`)** — suite-owned prompts, criteria, and scoring. `src/suites/translation/` is the first suite.
- **Data-driven language profiles** — no hand-maintained per-language stopword tables in code. Expected scripts come from `Intl.Locale(...).maximize()`, and stopword/trigram profiles are derived from the dictionary corpus being audited. Adding a locale to the dictionaries requires no code changes.
- **Vendored runtime (`vendor/omg/`)** — pinned OMG browser/WASM files copied from `bokuweb/omg` under Apache-2.0; source commit and sha256 checksums are recorded in `vendor/omg/NOTICE`.

## Usage

Requires Node.js 20+ and Yarn 1.x.

```bash
yarn install
```

### Translation audit for ZecHub dictionaries

```bash
yarn audit:translations \
  --dictionaries ../zechub-wiki/dictionaries \
  --markdown \
  --output /tmp/translation-audit.md
```

Useful flags: `--dictionaries <dir>`, `--json`, `--locale de,ja,yo`, `--scope wallet-filter-info|all`, `--detector exact|script|stopword|trigram|hybrid`, `--threshold`, `--review-threshold`, `--bench`, `--strict`, `--help`.

To generate per-locale checklists with the full English definition, current locale definition, verdict, probability, and reasons for every flagged entry:

```bash
yarn audit:translations \
  --dictionaries ../zechub-wiki/dictionaries \
  --reports-dir reports/zechub-wiki
```

Generated reports and CI artifacts live in `reports/` and `artifacts/`, which are gitignored so output does not bloat the repo.

Export labeled samples for the OMG model benchmark:

```bash
yarn audit:translations \
  --dictionaries ../zechub-wiki/dictionaries \
  --export-samples /tmp/translation-benchmark-samples.json
```

### DAO DAO UI target

`config/targets.json` describes translation targets. It supports both flat
`<dir>/<locale>.json` dictionaries (ZecHub) and `<dir>/<locale>/translation.json`
packages (DAO DAO UI). Target defaults fill in the locales directory, scope, and
real locale list (`bad`/`dog` test locales are excluded).

```bash
yarn audit:translations \
  --target dao-dao-ui \
  --root ../dao-dao-ui \
  --markdown \
  --output /tmp/dao-dao-translation-audit.md \
  --reports-dir reports/dao-dao-ui

yarn audit:translations \
  --target dao-dao-ui \
  --root ../dao-dao-ui \
  --export-samples /tmp/dao-dao-translation-samples.json
```

DAO DAO UI's fork branch also carries the static key-drift checker
(`packages/i18n/scripts/checkLocaleDrift.js` on `hard-nett/dao-dao-ui`), which
reports missing, extra, and still-English keys compared with `en`:

```bash
node ../dao-dao-ui/packages/i18n/scripts/checkLocaleDrift.js \
  --markdown \
  --output /tmp/dao-dao-locale-drift.md \
  --reports-dir reports/dao-dao-ui-drift
```

`--reports-dir` writes `index.md` plus one Markdown file per locale with every
flagged translation key and its full English/current definitions.

CI exercises both targets: it clones ZecHub's dictionaries and the DAO DAO UI
fork branch, runs both audits, runs the static drift checker, and resolves the
DAO DAO UI benchmark samples with `--dry-run`. Aggregate reports and per-locale
definition checklists are uploaded as workflow artifacts.

### Translation decision-model benchmark (OMG + Transformers.js)

```bash
yarn benchmark:translation-models --dry-run
yarn benchmark:translation-models --max-samples 3 --models qwen2.5-0.5b-instruct
yarn benchmark:translation-models   # all catalog models, all samples
```

Options: `--samples`, `--catalog`, `--models`, `--output`, `--max-samples`, `--device`, `--orders`, `--calibrate`, `--lock`, `--dry-run`, `--help`.

Model weights are downloaded on first run through `@huggingface/transformers` into the local Hugging Face cache and are not checked in. The catalog lives at `config/translation-models.json`.

### Tests

```bash
yarn test
yarn typecheck
```

## Adding another suite

1. Define one or more `ChoiceQuestionSpec` prompts/criteria under `src/suites/<suite>/`.
2. Call `loadOmgDecisionRuntime` from `src/engine/omg-runtime.ts` with the model artifact from `src/engine/models.ts`, passing the suite's questions in `decide({ state, questions })`.
3. Reuse `computeConfusionMetrics` / `pairwiseAgreementMatrix` from `src/engine/metrics.ts` for binary evaluation reports.
4. Add a CLI entrypoint under `src/cli/` and a package script.

## ZecHub results

Audit and benchmark findings for ZecHub are reported on the tracking issue rather than committed into `zechub-wiki`: https://github.com/ZecHub/zechub-wiki/issues/1412
