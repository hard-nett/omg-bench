import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const cliPath = fileURLToPath(
  new URL("../src/cli/audit-translations.ts", import.meta.url),
);

const writeLocale = (root: string, locale: string, content: unknown) => {
  const dir = join(root, locale);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "translation.json"), JSON.stringify(content, null, 2));
};

test("writes per-locale reports with full definitions for directory dictionaries", () => {
  const workDir = mkdtempSync(join(tmpdir(), "omg-bench-reports-"));
  try {
    const localesDir = join(workDir, "locales");
    const reportsDir = join(workDir, "reports");
    const aggregatePath = join(workDir, "audit.md");
    writeLocale(localesDir, "en", {
      button: {
        save: "Save changes",
        cancel: "Cancel",
      },
      features: {
        shielded:
          "Shielded transactions hide the sender, recipient, and amount.",
      },
    });
    writeLocale(localesDir, "es", {
      button: {
        save: "Guardar cambios",
        cancel: "Cancel",
      },
      features: {
        shielded:
          "Shielded transactions hide the sender, recipient, and amount.",
      },
    });

    execFileSync(
      process.execPath,
      [
        "--import",
        "tsx",
        cliPath,
        "--dictionaries",
        localesDir,
        "--scope",
        "all",
        "--markdown",
        "--output",
        aggregatePath,
        "--reports-dir",
        reportsDir,
      ],
      { cwd: repoRoot, stdio: "pipe" },
    );

    const aggregate = readFileSync(aggregatePath, "utf8");
    assert.match(aggregate, /^# Translation language audit/m);

    const index = readFileSync(join(reportsDir, "index.md"), "utf8");
    assert.match(index, /\| es \| 3 \| 2 \| 0 \| 1 \| \[es\.md\]\(\.\/es\.md\) \|/);
    assert.doesNotMatch(index, /\ben\.md\b/);

    const esReport = readFileSync(join(reportsDir, "es.md"), "utf8");
    assert.match(esReport, /Translation definitions needing attention: `es`/);
    assert.match(esReport, /- Path: `button\.cancel`/);
    assert.match(esReport, /- Verdict: `untranslated`/);
    assert.match(esReport, /\*\*English definition\*\*/);
    assert.match(esReport, /Shielded transactions hide the sender, recipient, and amount\./);
    assert.match(esReport, /\*\*Current `es` definition\*\*/);
    assert.doesNotMatch(esReport, /button\.save/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
