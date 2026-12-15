import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  computeConfusionMetrics,
  pairwiseAgreementMatrix,
} from "../src/engine/metrics";
import {
  getModelArtifact,
  lockModel,
  readModelCatalog,
} from "../src/engine/models";

test("computes binary confusion metrics including invalid predictions", () => {
  const metrics = computeConfusionMetrics([
    { label: 1, predicted: true },
    { label: 1, predicted: false },
    { label: 0, predicted: false },
    { label: 0, predicted: true },
    { label: 1, predicted: null },
  ]);
  assert.equal(metrics.total, 5);
  assert.equal(metrics.tp, 1);
  assert.equal(metrics.fn, 2);
  assert.equal(metrics.tn, 1);
  assert.equal(metrics.fp, 1);
  assert.equal(metrics.invalid, 1);
  assert.equal(metrics.accuracy, 0.4);
  assert.equal(metrics.precision, 0.5);
  assert.equal(metrics.recall, 1 / 3);
});

test("computes pairwise agreement over shared record ids", () => {
  const matrix = pairwiseAgreementMatrix({
    left: [
      { id: "a", predicted: true },
      { id: "b", predicted: false },
    ],
    right: [
      { id: "a", predicted: true },
      { id: "b", predicted: true },
      { id: "c", predicted: false },
    ],
  });
  assert.equal(matrix.left.right, 0.5);
  assert.equal(matrix.right.left, 0.5);
  assert.equal(matrix.left.left, 1);
});

test("resolves and locks catalog models", () => {
  const sourcePath = new URL("../config/translation-models.json", import.meta.url);
  const catalogPath = join(
    mkdtempSync(join(tmpdir(), "omg-bench-catalog-")),
    "models.json",
  );
  writeFileSync(catalogPath, readFileSync(sourcePath));
  const catalog = readModelCatalog(catalogPath);
  const { modelId, artifact } = getModelArtifact(catalog);
  assert.equal(modelId, catalog.locked);
  assert.ok(artifact.repo);
  assert.throws(() => getModelArtifact(catalog, "missing-model"), /unknown model/);
  const locked = lockModel(catalogPath, "qwen2.5-0.5b-instruct");
  assert.equal(locked.locked, "qwen2.5-0.5b-instruct");
  assert.equal(readModelCatalog(catalogPath).locked, "qwen2.5-0.5b-instruct");
});
