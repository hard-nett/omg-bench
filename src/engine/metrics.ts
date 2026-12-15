export interface ClassifiedRecord {
  label: number;
  predicted: boolean | null;
}

export interface ConfusionMetrics {
  total: number;
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  invalid: number;
  accuracy: number;
  precision: number;
  recall: number;
  f1: number;
  specificity: number;
  falsePositiveRate: number;
  falseNegativeRate: number;
}

export function computeConfusionMetrics(
  records: ClassifiedRecord[],
): ConfusionMetrics {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  let invalid = 0;
  for (const record of records) {
    if (record.predicted === null) {
      invalid += 1;
      if (record.label === 1) fn += 1;
      else fp += 1;
      continue;
    }
    if (record.label === 1 && record.predicted) tp += 1;
    else if (record.label === 1) fn += 1;
    else if (record.predicted) fp += 1;
    else tn += 1;
  }
  const total = records.length;
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  const f1 =
    precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return {
    total,
    tp,
    fp,
    tn,
    fn,
    invalid,
    accuracy: total === 0 ? 0 : (tp + tn) / total,
    precision,
    recall,
    f1,
    specificity: tn + fp === 0 ? 0 : tn / (tn + fp),
    falsePositiveRate: fp + tn === 0 ? 0 : fp / (fp + tn),
    falseNegativeRate: fn + tp === 0 ? 0 : fn / (fn + tp),
  };
}

export interface PairwiseClassificationRecord {
  id: string;
  predicted: boolean | null;
}

export function pairwiseAgreementMatrix(
  recordsByModel: Record<string, PairwiseClassificationRecord[]>,
): Record<string, Record<string, number>> {
  const modelIds = Object.keys(recordsByModel);
  const matrix: Record<string, Record<string, number>> = {};
  for (const left of modelIds) {
    matrix[left] = {};
    const leftRecords = new Map(
      recordsByModel[left].map((record) => [record.id, record.predicted]),
    );
    for (const right of modelIds) {
      const rightRecords = new Map(
        recordsByModel[right].map((record) => [record.id, record.predicted]),
      );
      const common = [...leftRecords.keys()].filter((id) =>
        rightRecords.has(id),
      );
      const agree = common.filter(
        (id) => leftRecords.get(id) === rightRecords.get(id),
      ).length;
      matrix[left][right] = common.length === 0 ? 0 : agree / common.length;
    }
  }
  return matrix;
}
