export type Language = "zh" | "en";
export type Label = boolean | string | number;
export type Question =
  | { type: "noul"; instructions: string }
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "score"; instructions: string; criteria: string[] };
export type Questions = Record<string, Question>;
export interface Sample {
  id: string;
  language: Language;
  batch: string;
  archetype: number;
  state: Record<string, unknown>;
  questions: Questions;
  labels: Record<string, Label>;
}
export const noul = (instructions: string): Question => ({ type: "noul", instructions });
export const choice = (instructions: string, criteria: Record<string, string>): Question => ({
  type: "choice",
  instructions,
  criteria,
});
export const score = (instructions: string, criteria: string[]): Question => ({
  type: "score",
  instructions,
  criteria,
});
export type Pair = readonly [en: string, zh: string];
export const local = (language: Language, pair: Pair) => pair[language === "en" ? 0 : 1];
export const subjects: Pair[] = [
  ["museum exhibit", "博物馆展览"],
  ["garden club", "园艺社团"],
  ["book fair", "图书展"],
  ["community choir", "社区合唱团"],
  ["ceramics workshop", "陶艺工作坊"],
  ["birdwatching event", "观鸟活动"],
  ["school theatre", "校园剧场"],
  ["science festival", "科学节"],
  ["library programme", "图书馆活动"],
  ["art market", "艺术市集"],
];
export interface Recipe {
  batch: string;
  questions: Questions;
  count: number;
  example(language: Language, archetype: number, variant: number): Pick<Sample, "state" | "labels">;
}
export function expand(recipe: Recipe): Sample[] {
  return (["zh", "en"] as const)
    .flatMap((language) =>
      Array.from({ length: recipe.count }, (_, archetype) =>
        subjects.map((_, variant) => ({
          id: `${recipe.batch}-${language}-${archetype}-${variant}`,
          language,
          batch: recipe.batch,
          archetype,
          questions: recipe.questions,
          ...recipe.example(language, archetype, variant),
        })),
      ),
    )
    .flat();
}

/** Recipe indices and report keys are generated together; fail explicitly if they diverge. */
export function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing synthetic fixture value");
  return value;
}
