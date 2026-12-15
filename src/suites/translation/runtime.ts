import type { ModelArtifact } from "../../engine/models";
import {
  loadOmgDecisionRuntime,
  type OmgDecisionOptions,
} from "../../engine/omg-runtime";
import {
  TRANSLATION_QUESTION_ID,
  translationQuestions,
} from "./question";

export interface TranslationModelDecision {
  modelId: string;
  choice: string;
  probabilities: Record<string, number>;
  confidence: number;
  englishProbability: number;
  predictedEnglish: boolean;
  candidateMass: Record<string, number>;
  inputTokens: number;
}

export interface TranslationDecisionRuntime {
  modelId: string;
  artifact: ModelArtifact;
  labels: string;
  decide(
    text: string,
    options?: OmgDecisionOptions,
  ): Promise<TranslationModelDecision>;
  dispose(): Promise<void>;
}

export async function loadTranslationDecisionRuntime(options: {
  modelId: string;
  artifact: ModelArtifact;
  device?: string;
  onProgress?: (event: unknown) => void;
}): Promise<TranslationDecisionRuntime> {
  const runtime = await loadOmgDecisionRuntime(options);
  return {
    modelId: runtime.modelId,
    artifact: runtime.artifact,
    labels: runtime.labels,
    async decide(text, decideOptions = {}) {
      const response = await runtime.decide(
        { state: text, questions: translationQuestions() },
        decideOptions,
      );
      const answer = response.answers[TRANSLATION_QUESTION_ID];
      if (!answer) {
        throw new Error(
          `OMG runtime did not return an answer for ${TRANSLATION_QUESTION_ID}`,
        );
      }
      const probabilities = answer.probabilities;
      return {
        modelId: runtime.modelId,
        choice: answer.choice,
        probabilities,
        confidence: answer.confidence,
        englishProbability: probabilities.english ?? 0,
        predictedEnglish: answer.choice === "english",
        candidateMass: response.candidateMass,
        inputTokens: response.inputTokens,
      };
    },
    async dispose() {
      await runtime.dispose();
    },
  };
}
