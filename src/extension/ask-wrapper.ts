/**
 * Wrapper tools ask_user_choice / ask_user_question (T7, vía en este repo).
 *
 * gentle-pi bloquea estas preguntas en ctx.ui.custom() sin resolución
 * externa posible desde otra extensión (R4 en odd/tasks/pi-control-surface.md).
 * Registrando definiciones con los mismos nombres, la última extensión
 * cargada gana en el registro de tools de Pi: cuando pi-session-sync carga
 * después de gentle-pi, estas definiciones gobiernan y cada pregunta se
 * responde por la terminal (ctx.ui.select/input, el mismo fallback que el
 * original usa en modo RPC) o por el teléfono (POST /answer → frame de
 * control → la ejecución pendiente aquí se resuelve). Si gentle-pi carga
 * después, mandan las suyas y el teléfono conserva el comportamiento
 * anterior (la respuesta queda también en el borrador). Los formatos de
 * resultado replican los del original.
 */

export interface AskChoiceOption {
  label: string;
  description: string;
  value: string;
}

export interface AskChoiceParams {
  question: string;
  options: AskChoiceOption[];
  allowCustomResponse?: boolean;
  /** True only when every option is reversible and recommendedOption is a safe default. */
  reversible?: boolean;
  /** Option label safe to pick automatically when reversible is true. */
  recommendedOption?: string;
}

export interface AskQuestionData {
  question: string;
  header: string;
  options: Array<{ label: string; description: string; preview?: string }>;
  multiSelect?: boolean;
  /** True only when every option is reversible and recommendedOption is a safe default. */
  reversible?: boolean;
  /** Option label safe to pick automatically when reversible is true. */
  recommendedOption?: string;
}

export interface AskAnswerRow {
  questionIndex: number;
  question: string;
  kind: "option" | "custom" | "multi";
  answer: string | null;
  selected?: string[];
  preview?: string;
}

export interface AskUiLike {
  select?: (title: string, options: string[]) => Promise<string | undefined>;
  input?: (title: string, placeholder?: string) => Promise<string | undefined>;
}

export interface AskToolContextLike {
  ui?: AskUiLike;
}

export interface AskToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  promptGuidelines?: string[];
  executionMode?: "sequential";
  execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    onUpdate?: unknown,
    ctx?: AskToolContextLike
  ) => Promise<{ content: Array<{ type: "text"; text: string }>; details?: Record<string, unknown> }>;
}

export interface AskWrapperDeps {
  emitBlocked: (toolName: "ask_user_choice" | "ask_user_question", active: boolean) => void;
  hasPhoneChannel: () => boolean;
  waitForPhoneAnswer: () => Promise<string>;
}

const CUSTOM_CHOICE_LABEL = "Type your answer";
const CUSTOM_ROW_LABEL = "Type something.";
const MULTI_DONE_LABEL = "Done";

type ChoiceSelection =
  | { value: string; label: string; index: number }
  | { customResponse: string };

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function stripQuestionPrefix(text: string, question: string): string {
  const prefix = `${question}:`;
  return text.startsWith(prefix) ? text.slice(prefix.length).trim() : text;
}

/** La opción cuyo label aparece en el texto del teléfono (el más largo manda). */
function matchOptionByLabel<T extends { label: string }>(options: T[], text: string): T | undefined {
  return options
    .filter((option) => option.label.length > 0 && text.includes(option.label))
    .sort((a, b) => b.label.length - a.label.length)[0];
}

function choiceResult(
  params: AskChoiceParams,
  selection: ChoiceSelection | undefined
): { content: Array<{ type: "text"; text: string }>; details: Record<string, unknown> } {
  const base = { question: params.question, options: params.options };
  if (selection === undefined) {
    return {
      content: [{ type: "text", text: "User cancelled the choice" }],
      details: { ...base, cancelled: true }
    };
  }
  if ("customResponse" in selection) {
    return {
      content: [{ type: "text", text: `User responded: ${selection.customResponse}` }],
      details: { ...base, customResponse: selection.customResponse }
    };
  }
  return {
    content: [
      {
        type: "text",
        text: `User selected: ${selection.index}. ${selection.label} (value: ${selection.value})`
      }
    ],
    details: { ...base, selection }
  };
}

async function terminalChoice(
  ui: AskUiLike,
  params: AskChoiceParams
): Promise<ChoiceSelection | undefined> {
  const allowCustom = params.allowCustomResponse !== false;
  const labels = params.options.map((option) => option.label);
  const picked = await ui.select!(
    params.question,
    allowCustom ? [...labels, CUSTOM_CHOICE_LABEL] : labels
  );
  if (picked === undefined) return undefined;
  if (allowCustom && picked === CUSTOM_CHOICE_LABEL) {
    const text = await ui.input?.(params.question, CUSTOM_CHOICE_LABEL);
    return text !== undefined && text.trim().length > 0 ? { customResponse: text } : undefined;
  }
  const index = params.options.findIndex((option) => option.label === picked);
  if (index < 0) return undefined;
  const option = params.options[index];
  return { value: option.value, label: option.label, index: index + 1 };
}

function choiceFromPhoneText(params: AskChoiceParams, rawText: string): ChoiceSelection {
  const text = stripQuestionPrefix(rawText.trim(), params.question);
  const match = matchOptionByLabel(params.options, text);
  if (match) {
    return { value: match.value, label: match.label, index: params.options.indexOf(match) + 1 };
  }
  return { customResponse: text };
}

function answerBody(answer: AskAnswerRow): string {
  if (answer.kind === "multi") return `selected: ${(answer.selected ?? []).join(", ")}`;
  if (answer.kind === "custom") {
    const body = `(custom) ${answer.answer ?? ""}`;
    const selected = answer.selected ?? [];
    return selected.length > 0 ? `${body} — selected: ${selected.join(", ")}` : body;
  }
  return answer.answer ?? "";
}

function answersText(answers: AskAnswerRow[]): string {
  if (answers.length === 0) return "The user answered the questionnaire.";
  const lines: string[] = [];
  for (const answer of answers) {
    lines.push(`${answer.questionIndex + 1}. ${answer.question} — ${answerBody(answer)}`);
    if (answer.preview !== undefined) lines.push(`   selected preview: ${answer.preview}`);
  }
  return lines.join("\n");
}

function cancelledQuestionnaire(): {
  content: Array<{ type: "text"; text: string }>;
  details: Record<string, unknown>;
} {
  return {
    content: [{ type: "text", text: "User cancelled the questionnaire" }],
    details: { cancelled: true }
  };
}

async function terminalCustomAnswer(
  ui: AskUiLike,
  question: AskQuestionData,
  selected: readonly string[] = []
): Promise<AskAnswerRow | undefined> {
  const text = await ui.input?.(`${question.header}: ${question.question}`, CUSTOM_ROW_LABEL);
  if (text === undefined || text.trim().length === 0) return undefined;
  return {
    questionIndex: -1,
    question: question.question,
    kind: "custom",
    answer: text,
    ...(question.multiSelect && selected.length > 0 ? { selected: [...selected] } : {})
  };
}

async function terminalMultiSelect(
  ui: AskUiLike,
  question: AskQuestionData
): Promise<AskAnswerRow | undefined> {
  const toggled = question.options.map(() => false);
  const cap = Math.max(32, question.options.length + 2);
  for (let round = 0; round < cap; round++) {
    const roundOptions = [
      ...question.options.map((option, index) => `${toggled[index] ? "[x]" : "[ ]"} ${option.label}`),
      MULTI_DONE_LABEL,
      CUSTOM_ROW_LABEL
    ];
    const picked = await ui.select!(`${question.header}: ${question.question}`, roundOptions);
    if (picked === undefined) return undefined;
    const pickedIndex = roundOptions.indexOf(picked);
    if (pickedIndex === question.options.length) {
      return {
        questionIndex: -1,
        question: question.question,
        kind: "multi",
        answer: null,
        selected: question.options.filter((_o, i) => toggled[i]).map((o) => o.label)
      };
    }
    if (pickedIndex === question.options.length + 1) {
      return terminalCustomAnswer(
        ui,
        question,
        question.options.filter((_o, i) => toggled[i]).map((o) => o.label)
      );
    }
    if (pickedIndex < 0) return undefined;
    toggled[pickedIndex] = !toggled[pickedIndex];
    if (toggled.every(Boolean)) {
      return {
        questionIndex: -1,
        question: question.question,
        kind: "multi",
        answer: null,
        selected: question.options.map((o) => o.label)
      };
    }
  }
  return undefined;
}

async function terminalSingleSelect(
  ui: AskUiLike,
  question: AskQuestionData
): Promise<AskAnswerRow | undefined> {
  const labels = question.options.map((option) => option.label);
  const picked = await ui.select!(`${question.header}: ${question.question}`, [...labels, CUSTOM_ROW_LABEL]);
  if (picked === undefined) return undefined;
  if (picked === CUSTOM_ROW_LABEL) return terminalCustomAnswer(ui, question);
  const chosen = question.options.find((option) => option.label === picked);
  return {
    questionIndex: -1,
    question: question.question,
    kind: "option",
    answer: picked,
    ...(chosen?.preview !== undefined ? { preview: chosen.preview } : {})
  };
}

function rowsFromPhoneText(questions: AskQuestionData[], rawText: string): AskAnswerRow[] {
  const lines = rawText.split("\n");
  const rows: AskAnswerRow[] = [];
  questions.forEach((question, questionIndex) => {
    const prefix = `${question.question}:`;
    const line = lines.find((candidate) => candidate.trim().startsWith(prefix));
    if (line === undefined) return;
    const rest = line.trim().slice(prefix.length).trim();
    const contained = question.options.filter((option) => rest.includes(option.label));
    if (question.multiSelect) {
      rows.push({
        questionIndex,
        question: question.question,
        kind: "multi",
        answer: null,
        selected: contained.map((option) => option.label)
      });
    } else if (contained.length > 0) {
      rows.push({
        questionIndex,
        question: question.question,
        kind: "option",
        answer: contained[0].label
      });
    } else if (rest.length > 0) {
      rows.push({
        questionIndex,
        question: question.question,
        kind: "custom",
        answer: stripQuestionPrefix(rest, question.question)
      });
    }
  });
  return rows;
}

type RaceWinner<T> = { source: "phone"; text: string } | { source: "terminal"; value: T } | { source: "aborted" };

async function racePhoneTerminal<T>(
  deps: AskWrapperDeps,
  terminal: Promise<T> | null,
  signal?: AbortSignal
): Promise<RaceWinner<T>> {
  const racers: Array<Promise<RaceWinner<T>>> = [];
  if (deps.hasPhoneChannel()) {
    racers.push(deps.waitForPhoneAnswer().then((text): RaceWinner<T> => ({ source: "phone", text })));
  }
  if (terminal) {
    racers.push(terminal.then((value): RaceWinner<T> => ({ source: "terminal", value })));
  }
  if (signal) {
    racers.push(
      new Promise<RaceWinner<T>>((resolve) => {
        if (signal.aborted) resolve({ source: "aborted" });
        else signal.addEventListener("abort", () => resolve({ source: "aborted" }), { once: true });
      })
    );
  }
  return Promise.race(racers);
}

const REVERSIBLE_DESCRIPTION =
  "Set true ONLY when every option is reversible and recommendedOption is a safe default. Never true for destructive, publishing, deleting, exact-token, or provider-consent prompts.";
const RECOMMENDED_OPTION_DESCRIPTION =
  "Label of the option safe to auto-answer when reversible is true; must match one of this question's option labels exactly.";

/**
 * Agent-declared safe default for ask_user_choice, or undefined when the
 * declaration is absent, incomplete, points at a label that does not exist,
 * or the prompt is closed (allowCustomResponse=false).
 */
export function autoAnswerRecommendationsForChoice(params: AskChoiceParams): string[] | undefined {
  if (params.allowCustomResponse === false) return undefined;
  if (params.reversible !== true) return undefined;
  const recommended = typeof params.recommendedOption === "string" ? params.recommendedOption : undefined;
  if (!recommended) return undefined;
  if (!params.options.some((option) => option.label === recommended)) return undefined;
  return [recommended];
}

/**
 * Per-question safe defaults for ask_user_question, or undefined unless every
 * question declares reversible=true with a recommendedOption that exists in
 * its own options.
 */
export function autoAnswerRecommendationsForQuestions(questions: AskQuestionData[]): string[] | undefined {
  if (questions.length === 0) return undefined;
  const result: string[] = [];
  for (const question of questions) {
    if (question.reversible !== true) return undefined;
    const recommended = typeof question.recommendedOption === "string" ? question.recommendedOption : undefined;
    if (!recommended) return undefined;
    if (!question.options.some((option) => option.label === recommended)) return undefined;
    result.push(recommended);
  }
  return result;
}

const CHOICE_PARAMETERS: Record<string, unknown> = {
  type: "object",
  properties: {
    question: { type: "string", description: "The one question to display" },
    options: {
      type: "array",
      minItems: 2,
      maxItems: 4,
      description: "Two to four ordered options",
      items: {
        type: "object",
        properties: {
          label: { type: "string", description: "User-facing option label" },
          description: { type: "string", description: "User-facing option description" },
          value: {
            type: "string",
            description:
              "Opaque envelope-owned answer token returned only after selection. Generated by the tool-call author and copied verbatim into the result when that option is selected; never invent or guess values."
          }
        },
        required: ["label", "description", "value"],
        additionalProperties: false
      }
    },
    allowCustomResponse: {
      type: "boolean",
      description:
        "Defaults to true: shows a \"Type your answer\" free-text entry. Set false for provider-owned consent prompts, maintenance authorizations, or any exact opaque-token decision."
    },
    reversible: {
      type: "boolean",
      description: REVERSIBLE_DESCRIPTION
    },
    recommendedOption: {
      type: "string",
      description: RECOMMENDED_OPTION_DESCRIPTION
    }
  },
  required: ["question", "options"],
  additionalProperties: false
};

const QUESTION_PARAMETERS: Record<string, unknown> = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      minItems: 1,
      maxItems: 4,
      description: "One to four questions rendered as a single questionnaire",
      items: {
        type: "object",
        properties: {
          question: { type: "string", description: "The full question text" },
          header: {
            type: "string",
            maxLength: 16,
            description: "Short progress header, at most 16 characters"
          },
          options: {
            type: "array",
            minItems: 2,
            maxItems: 4,
            description: "Two to four ordered options",
            items: {
              type: "object",
              properties: {
                label: { type: "string", maxLength: 60, description: "Short user-facing option label" },
                description: { type: "string", description: "One-line explanation shown under the label" },
                preview: {
                  type: "string",
                  description: "Optional markdown-flavored preview shown beside the focused option"
                }
              },
              required: ["label", "description"],
              additionalProperties: false
            }
          },
          multiSelect: {
            type: "boolean",
            default: false,
            description: "Allow selecting more than one option for this question"
          },
          reversible: {
            type: "boolean",
            description: REVERSIBLE_DESCRIPTION
          },
          recommendedOption: {
            type: "string",
            description: RECOMMENDED_OPTION_DESCRIPTION
          }
        },
        required: ["question", "header", "options"],
        additionalProperties: false
      }
    }
  },
  required: ["questions"],
  additionalProperties: false
};

export function createAskTools(deps: AskWrapperDeps): AskToolDefinition[] {
  const choice: AskToolDefinition = {
    name: "ask_user_choice",
    description:
      "Ask one single-select question with two to four ordered options. Use only when a genuine human decision remains and one question with two to four ordered options represents it exactly. The human may answer from the terminal or from their phone."
    ,
    parameters: CHOICE_PARAMETERS,
    promptGuidelines: [
      "Use ask_user_choice only when a genuine human decision remains and one single-select question with two to four ordered options represents it exactly; when no genuine human decision remains, execute the authorized work without asking, and a technical decision the agent owns never becomes an ask_user_choice call.",
      "ask_user_choice shows a \"Type your answer\" free-text entry by default, so keep two to four concrete options and never add an Other option.",
      "Pass allowCustomResponse: false to ask_user_choice for provider-owned consent prompts, maintenance authorizations, or any decision that requires an exact opaque token.",
      "Set reversible: true with recommendedOption only when every option is reversible and the recommended one is a safe default; never for destructive, publishing, deleting, exact-token, or provider-consent prompts."
    ],
    executionMode: "sequential",
    async execute(_toolCallId, rawParams, signal, _onUpdate, ctx) {
      const params = rawParams as unknown as AskChoiceParams;
      const ui = ctx?.ui ?? {};
      const hasTerminal = typeof ui.select === "function";
      if (!hasTerminal && !deps.hasPhoneChannel()) {
        throw new Error("ask_user_choice is unavailable outside the interactive TUI");
      }
      deps.emitBlocked("ask_user_choice", true);
      try {
        const winner = await racePhoneTerminal<ChoiceSelection | undefined>(
          deps,
          hasTerminal ? terminalChoice(ui, params).catch(() => undefined) : null,
          signal
        );
        if (winner.source === "aborted") return choiceResult(params, undefined);
        if (winner.source === "phone") return choiceResult(params, choiceFromPhoneText(params, winner.text));
        return choiceResult(params, winner.value);
      } finally {
        deps.emitBlocked("ask_user_choice", false);
      }
    }
  };

  const question: AskToolDefinition = {
    name: "ask_user_question",
    description:
      "Ask one to four structured questions in a single call, each with two to four ordered options. Use only when a genuine human decision remains and one to four structured questions represent it exactly. The human may answer from the terminal or from their phone."
    ,
    parameters: QUESTION_PARAMETERS,
    promptGuidelines: [
      "Use ask_user_question only when a genuine human decision remains and one to four structured questions represent it exactly; when no genuine human decision remains, execute the authorized work without asking, and a technical decision the agent owns never becomes an ask_user_question call.",
      "Set reversible: true with recommendedOption per question only when every option is reversible and the recommended one is a safe default; never for destructive, publishing, deleting, exact-token, or provider-consent prompts."
    ],
    executionMode: "sequential",
    async execute(_toolCallId, rawParams, signal, _onUpdate, ctx) {
      const params = rawParams as unknown as { questions?: AskQuestionData[] };
      const questions = params.questions ?? [];
      if (!Array.isArray(questions) || questions.length === 0 || questions.length > 4) {
        return {
          content: [{ type: "text" as const, text: "Invalid questionnaire: expected one to four questions" }],
          details: { errorKind: "invalid" }
        };
      }
      const ui = ctx?.ui ?? {};
      const hasTerminal = typeof ui.select === "function";
      if (!hasTerminal && !deps.hasPhoneChannel()) {
        return {
          content: [
            { type: "text" as const, text: "Error: ask_user_question is unavailable outside the interactive TUI" }
          ],
          details: { errorKind: "unavailable_outside_tui" }
        };
      }
      deps.emitBlocked("ask_user_question", true);
      try {
        const terminal = hasTerminal
          ? (async (): Promise<AskAnswerRow[] | undefined> => {
              const answers: AskAnswerRow[] = [];
              for (let index = 0; index < questions.length; index++) {
                const item = questions[index];
                const answer = item.multiSelect
                  ? await terminalMultiSelect(ui, item)
                  : await terminalSingleSelect(ui, item);
                if (answer === undefined) return undefined;
                answers.push({ ...answer, questionIndex: index });
              }
              return answers;
            })().catch(() => undefined)
          : null;
        const winner = await racePhoneTerminal<AskAnswerRow[] | undefined>(deps, terminal, signal);
        if (winner.source === "aborted") return cancelledQuestionnaire();
        if (winner.source === "phone") {
          const rows = rowsFromPhoneText(questions, winner.text);
          const complete = rows.length === questions.length;
          return {
            content: [{ type: "text", text: complete ? answersText(rows) : winner.text }],
            details: { answers: rows }
          };
        }
        if (winner.value === undefined) return cancelledQuestionnaire();
        return {
          content: [{ type: "text", text: answersText(winner.value) }],
          details: { answers: winner.value }
        };
      } finally {
        deps.emitBlocked("ask_user_question", false);
      }
    }
  };

  return [choice, question];
}

// Re-exported for callers that only need the raw record view of params.
export { asRecord };
