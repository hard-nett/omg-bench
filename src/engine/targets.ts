import { readFileSync } from "node:fs";

export interface TranslationTarget {
  repo: string;
  ref: string;
  localesDir: string;
  scope: "wallet-filter-info" | "all";
  locales?: string[];
  driftScript?: string;
  notes?: string;
}

export interface TargetCatalog {
  [name: string]: TranslationTarget;
}

export function readTargetCatalog(catalogPath: string): TargetCatalog {
  return JSON.parse(readFileSync(catalogPath, "utf8")) as TargetCatalog;
}

export function getTranslationTarget(
  catalog: TargetCatalog,
  name: string,
): TranslationTarget {
  const target = catalog[name];
  if (!target) {
    throw new Error(
      `unknown target ${JSON.stringify(name)}; available: ${Object.keys(catalog).join(", ")}`,
    );
  }
  return target;
}
