export type Language = "zh" | "en";
export interface BoxLabel {
  top: number;
  bottom: number;
  left: number;
  right: number;
}
export type Label = boolean | string | number | BoxLabel;
export type Question =
  | { type: "noul"; instructions: string }
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "score"; instructions: string; criteria: string[] }
  | { type: "box"; instructions: string };
export type Questions = Record<string, Question>;
export type AssetMap = Record<string, { type: "image"; format: "png"; data_base64: string }>;
export interface Sample {
  id: string;
  language: Language;
  batch: string;
  archetype: number;
  state: Record<string, unknown>;
  assets?: AssetMap;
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
export const box = (instructions: string): Question => ({ type: "box", instructions });
export function isBoxLabel(value: unknown): value is BoxLabel {
  if (!value || typeof value !== "object") return false;
  const b = value as Record<string, unknown>;
  return (
    typeof b.top === "number" &&
    typeof b.bottom === "number" &&
    typeof b.left === "number" &&
    typeof b.right === "number" &&
    b.top < b.bottom &&
    b.left < b.right
  );
}
export function boxIoU(a: BoxLabel, b: BoxLabel): number {
  const interTop = Math.max(a.top, b.top);
  const interBottom = Math.min(a.bottom, b.bottom);
  const interLeft = Math.max(a.left, b.left);
  const interRight = Math.min(a.right, b.right);
  const interW = Math.max(0, interRight - interLeft);
  const interH = Math.max(0, interBottom - interTop);
  const interArea = interW * interH;
  const areaA = Math.max(0, a.bottom - a.top) * Math.max(0, a.right - a.left);
  const areaB = Math.max(0, b.bottom - b.top) * Math.max(0, b.right - b.left);
  const union = areaA + areaB - interArea;
  return union > 0 ? interArea / union : 0;
}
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
  example(
    language: Language,
    archetype: number,
    variant: number,
  ): Pick<Sample, "state" | "labels" | "assets">;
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
