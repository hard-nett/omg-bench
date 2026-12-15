import type { ChoiceQuestionSpec } from "../../engine/omg-runtime";

export const TRANSLATION_QUESTION_ID = "is_english";

export const TRANSLATION_QUESTION: ChoiceQuestionSpec = {
  instructions:
    "Is the text written in English? Choose English if it is English, including untranslated English text copied from the source. Otherwise choose Not English.",
  criteria: {
    english: "English",
    non_english: "Not English",
  },
};

export function translationQuestions(): Record<string, ChoiceQuestionSpec> {
  return {
    [TRANSLATION_QUESTION_ID]: {
      instructions: TRANSLATION_QUESTION.instructions,
      criteria: { ...TRANSLATION_QUESTION.criteria },
    },
  };
}
