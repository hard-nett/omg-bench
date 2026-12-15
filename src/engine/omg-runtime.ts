import { readFileSync } from "node:fs";
import type { ModelArtifact } from "./models";

const OMG_LAYOUT = {
  layout: "label",
  turn_start: "<|im_start|>",
  turn_end: "<|im_end|>",
  user: "user",
  model: "assistant",
  bos: false,
  assistant_prefix: [],
};
const OMG_LAYOUT_JSON = JSON.stringify(OMG_LAYOUT);

export interface ChoiceQuestionSpec {
  instructions: string;
  criteria: Record<string, string>;
}

export interface OmgDecisionInput {
  state: string;
  questions: Record<string, ChoiceQuestionSpec>;
}

export interface OmgDecisionOptions {
  orders?: number;
  calibrate?: boolean;
  temperature?: number;
}

export interface OmgChoiceAnswer {
  type: "choice";
  choice: string;
  probabilities: Record<string, number>;
  confidence: number;
}

export interface OmgDecisionResult {
  modelId: string;
  answers: Record<string, OmgChoiceAnswer>;
  candidateMass: Record<string, number>;
  inputTokens: number;
}

export interface OmgDecisionRuntime {
  modelId: string;
  artifact: ModelArtifact;
  labels: string;
  decide(
    input: OmgDecisionInput,
    options?: OmgDecisionOptions,
  ): Promise<OmgDecisionResult>;
  dispose(): Promise<void>;
}

interface DecisionRequest {
  model: string;
  state: string;
  questions: Record<
    string,
    { type: "choice"; instructions: string; criteria: Record<string, string> }
  >;
}

interface OmgSegment {
  kind: string;
  value: string;
}

interface OmgBranch {
  id: string;
  keys: string[];
  order: number[];
  segments: OmgSegment[];
}

interface OmgPlan {
  prefix: OmgSegment[];
  branches: OmgBranch[];
}

interface OmgChoiceAnswerResponse {
  type: "choice";
  choice: string;
  probabilities: Record<string, number>;
  confidence: number;
}

interface OmgAnswerResponse {
  response: {
    model: string;
    answers: Record<string, OmgChoiceAnswerResponse>;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  diagnostics?: {
    candidate_mass?: Record<string, number>;
  };
}

function readLogitsRow(
  logits: any,
  labelIds: number[],
  keyCount: number,
): { logits: number[]; candidate_mass: number } {
  const dims = logits.dims as number[];
  if (dims.length !== 3 || dims[0] !== 1) {
    throw new Error(`unexpected logits shape ${JSON.stringify(dims)}`);
  }
  const [, positions, vocabulary] = dims;
  const data = logits.data as ArrayLike<number>;
  const offset = (positions - 1) * vocabulary;
  const selectedIds = labelIds.slice(0, keyCount);
  const optionLogits = selectedIds.map((id) => Number(data[offset + id]));

  let selectedMax = -Infinity;
  for (const id of selectedIds) {
    const value = Number(data[offset + id]);
    if (value > selectedMax) selectedMax = value;
  }
  let selectedSum = 0;
  for (const id of selectedIds) {
    selectedSum += Math.exp(Number(data[offset + id]) - selectedMax);
  }
  const selectedLse = selectedMax + Math.log(selectedSum);

  let vocabularyMax = -Infinity;
  for (let index = 0; index < vocabulary; index += 1) {
    const value = Number(data[offset + index]);
    if (value > vocabularyMax) vocabularyMax = value;
  }
  let vocabularySum = 0;
  for (let index = 0; index < vocabulary; index += 1) {
    vocabularySum += Math.exp(Number(data[offset + index]) - vocabularyMax);
  }
  const vocabularyLse = vocabularyMax + Math.log(vocabularySum);
  return {
    logits: optionLogits,
    candidate_mass: Math.exp(selectedLse - vocabularyLse),
  };
}

function labelTokenIds(tokenizer: any, labels: string): number[] {
  const ids: number[] = [];
  for (const label of labels) {
    const encoded = tokenizer.encode(label, { add_special_tokens: false });
    if (!Array.isArray(encoded) || encoded.length !== 1) break;
    ids.push(Number(encoded[0]));
  }
  if (ids.length === 0) {
    throw new Error("tokenizer cannot encode option labels as single tokens");
  }
  return ids;
}

function renderBranchPrompt(
  tokenizer: any,
  request: DecisionRequest,
  state: string,
  branch: OmgBranch,
  labels: string,
): string {
  const question = request.questions[branch.id];
  if (!question) throw new Error(`missing question ${branch.id}`);
  const lines = branch.keys.map((key, index) => {
    const label = labels[index];
    if (!label) {
      throw new Error(
        `question ${branch.id} has more options than single-token labels`,
      );
    }
    const description = question.criteria[key];
    return description ? `${label}: ${key} — ${description}` : `${label}: ${key}`;
  });
  const userText = [
    "State:",
    state,
    "",
    `Question: ${question.instructions}`,
    ...lines,
    "Answer with one letter.",
  ].join("\n");
  const prompt = tokenizer.apply_chat_template(
    [{ role: "user", content: userText }],
    { tokenize: false, add_generation_prompt: true },
  );
  if (typeof prompt !== "string") {
    throw new Error("tokenizer chat template did not return a prompt string");
  }
  return prompt;
}

async function loadOmgCore() {
  const omg = await import("../../vendor/omg/omg.mjs");
  const wasm = readFileSync(
    new URL("../../vendor/omg/omg_bg.wasm", import.meta.url),
  );
  await omg.default({ module_or_path: wasm });
  return omg;
}

async function forwardPrompt(
  model: any,
  tokenizer: any,
  prompt: string,
  labelIds: number[],
  keyCount: number,
  Tensor: any,
) {
  const inputs = tokenizer(prompt, { add_special_tokens: false });
  try {
    let output: any;
    try {
      output = await model.forward({
        ...inputs,
        num_logits_to_keep: new Tensor("int64", [BigInt(1)], []),
      });
    } catch {
      output = await model.forward(inputs);
    }
    try {
      const row = readLogitsRow(output.logits, labelIds, keyCount);
      const tokens = Array.from(inputs.input_ids.dims as number[]).reduce(
        (left, right) => left * right,
        1,
      );
      return { row, tokens };
    } finally {
      for (const value of Object.values(output)) {
        const tensor = value as { dispose?: () => void } | null;
        if (tensor && typeof tensor.dispose === "function") tensor.dispose();
      }
    }
  } finally {
    for (const value of Object.values(inputs)) {
      const tensor = value as { dispose?: () => void } | null;
      if (tensor && typeof tensor.dispose === "function") tensor.dispose();
    }
  }
}

function toDecisionRequest(
  input: OmgDecisionInput,
  modelId: string,
): DecisionRequest {
  const questions: DecisionRequest["questions"] = {};
  for (const [id, question] of Object.entries(input.questions)) {
    questions[id] = {
      type: "choice",
      instructions: question.instructions,
      criteria: { ...question.criteria },
    };
  }
  return { model: modelId, state: input.state, questions };
}

export async function loadOmgDecisionRuntime(options: {
  modelId: string;
  artifact: ModelArtifact;
  device?: string;
  onProgress?: (event: unknown) => void;
}): Promise<OmgDecisionRuntime> {
  const { modelId, artifact } = options;
  const [omg, transformers] = await Promise.all([
    loadOmgCore(),
    import("@huggingface/transformers"),
  ]);
  const tokenizer = await transformers.AutoTokenizer.from_pretrained(
    artifact.repo,
    {
      revision: artifact.revision,
      progress_callback: options.onProgress,
    },
  );
  const model = await transformers.AutoModelForCausalLM.from_pretrained(
    artifact.repo,
    {
      revision: artifact.revision,
      dtype: artifact.dtype as any,
      device: (options.device ?? "cpu") as any,
      progress_callback: options.onProgress,
    },
  );

  const omgLabels = omg.labels();
  const ids = labelTokenIds(tokenizer, omgLabels);
  const labels = omgLabels.slice(0, ids.length);

  async function evaluateBranches(
    request: DecisionRequest,
    branches: OmgBranch[],
    state: string,
  ) {
    const rows: Array<{ logits: number[]; candidate_mass: number }> = [];
    let tokens = 0;
    for (const branch of branches) {
      const prompt = renderBranchPrompt(tokenizer, request, state, branch, labels);
      const result = await forwardPrompt(
        model,
        tokenizer,
        prompt,
        ids,
        branch.keys.length,
        transformers.Tensor,
      );
      rows.push(result.row);
      tokens += result.tokens;
    }
    return { rows, tokens };
  }

  return {
    modelId,
    artifact,
    labels,
    async decide(input, decideOptions = {}) {
      const orders = decideOptions.orders ?? 2;
      const calibrate = decideOptions.calibrate ?? false;
      const temperature = decideOptions.temperature ?? 1;
      const request = toDecisionRequest(input, modelId);
      const requestJson = JSON.stringify(request);
      const plan = JSON.parse(
        omg.plan(requestJson, OMG_LAYOUT_JSON, orders, ids.length),
      ) as OmgPlan;

      const contentFree = omg.content_free_state();
      let baselinePlan: OmgPlan | null = null;
      if (calibrate) {
        baselinePlan = JSON.parse(
          omg.plan(
            JSON.stringify({ ...request, state: contentFree }),
            OMG_LAYOUT_JSON,
            orders,
            ids.length,
          ),
        ) as OmgPlan;
      }

      const baseline = baselinePlan
        ? await evaluateBranches(
            { ...request, state: contentFree },
            baselinePlan.branches,
            contentFree,
          )
        : null;
      const baselineRowsJson = baseline ? JSON.stringify(baseline.rows) : undefined;
      const main = await evaluateBranches(request, plan.branches, input.state);

      const second = JSON.parse(
        omg.plan_second(
          requestJson,
          OMG_LAYOUT_JSON,
          orders,
          ids.length,
          JSON.stringify(main.rows),
          temperature,
          baselineRowsJson,
        ),
      ) as OmgPlan;

      let secondRowsJson: string | undefined;
      let secondBaselineRowsJson: string | undefined;
      let secondTokens = 0;
      let secondBaselineTokens = 0;
      if (second.branches.length > 0) {
        const secondBaseline = baselinePlan
          ? await evaluateBranches(
              { ...request, state: contentFree },
              second.branches,
              contentFree,
            )
          : null;
        secondBaselineRowsJson = secondBaseline
          ? JSON.stringify(secondBaseline.rows)
          : undefined;
        secondBaselineTokens = secondBaseline?.tokens ?? 0;
        const secondMain = await evaluateBranches(
          request,
          second.branches,
          input.state,
        );
        secondRowsJson = JSON.stringify(secondMain.rows);
        secondTokens = secondMain.tokens;
      }

      const inputTokens =
        main.tokens +
        secondTokens +
        (baseline?.tokens ?? 0) +
        secondBaselineTokens;
      const output = JSON.parse(
        omg.answer(
          requestJson,
          OMG_LAYOUT_JSON,
          orders,
          ids.length,
          JSON.stringify(main.rows),
          secondRowsJson,
          temperature,
          modelId,
          inputTokens,
          baselineRowsJson,
          secondBaselineRowsJson,
        ),
      ) as OmgAnswerResponse;

      const answers: Record<string, OmgChoiceAnswer> = {};
      for (const id of Object.keys(input.questions)) {
        const answer = output.response.answers[id];
        if (!answer || answer.type !== "choice") {
          throw new Error(`OMG runtime did not return a choice answer for ${id}`);
        }
        answers[id] = {
          type: "choice",
          choice: answer.choice,
          probabilities: Object.fromEntries(
            Object.entries(answer.probabilities).map(([key, value]) => [
              key,
              Number(value),
            ]),
          ),
          confidence: Number(answer.confidence),
        };
      }

      return {
        modelId,
        answers,
        candidateMass: output.diagnostics?.candidate_mass ?? {},
        inputTokens: output.response.usage?.input_tokens ?? inputTokens,
      };
    },
    async dispose() {
      await model.dispose?.();
    },
  };
}
