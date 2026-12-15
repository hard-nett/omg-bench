import { readFileSync, writeFileSync } from "node:fs";

export interface ModelArtifact {
  label: string;
  repo: string;
  revision: string;
  dtype: string;
  notes?: string;
}

export interface ModelCatalog {
  locked: string;
  models: Record<string, ModelArtifact>;
}

export function readModelCatalog(catalogPath: string): ModelCatalog {
  return JSON.parse(readFileSync(catalogPath, "utf8")) as ModelCatalog;
}

export function getModelArtifact(
  catalog: ModelCatalog,
  modelId?: string,
): { modelId: string; artifact: ModelArtifact } {
  const resolvedId = modelId ?? catalog.locked;
  const artifact = catalog.models[resolvedId];
  if (!artifact) {
    throw new Error(
      `unknown model ${JSON.stringify(resolvedId)}; available: ${Object.keys(
        catalog.models,
      ).join(", ")}`,
    );
  }
  return { modelId: resolvedId, artifact };
}

export function lockModel(catalogPath: string, modelId: string): ModelCatalog {
  const catalog = readModelCatalog(catalogPath);
  if (!catalog.models[modelId]) {
    throw new Error(
      `unknown model ${JSON.stringify(modelId)}; available: ${Object.keys(
        catalog.models,
      ).join(", ")}`,
    );
  }
  catalog.locked = modelId;
  writeFileSync(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`);
  return catalog;
}
