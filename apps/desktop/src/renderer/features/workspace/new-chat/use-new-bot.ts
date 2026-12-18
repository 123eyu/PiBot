import {
  type Bot,
  type BotCategory,
  type BuiltinRoleView,
  type ModelPreference,
  RpcError,
  RpcErrorCodes,
} from "@pibot/protocol";
import {
  actionError,
  avatarColors,
  avatarShapes,
  useAction,
  useNavigation,
  useRpc,
  useSettings,
  useWorkspace,
} from "@pibot/renderer-kit";
import { useEffect, useState } from "react";
import { useCatalog } from "../profile/catalog.ts";
import { useImageCatalog } from "../profile/image-catalog.ts";
import { normalizedThinking } from "../profile/ModelFields.tsx";
import { useVideoCatalog } from "../profile/video-catalog.ts";

const appearances = avatarShapes.flatMap((avatarShape) =>
  avatarColors.map((avatarColor) => ({ avatarShape, avatarColor })),
);

function rollAppearance(bots: readonly Bot[], previous?: (typeof appearances)[number]) {
  const used = new Set(bots.map((bot) => `${bot.avatarShape}:${bot.avatarColor}`));
  const available = appearances.filter((choice) => choice !== previous);
  const unused = available.filter(
    (choice) => !used.has(`${choice.avatarShape}:${choice.avatarColor}`),
  );
  const choices = unused.length ? unused : available;
  return (
    choices[Math.floor(Math.random() * choices.length)] ?? {
      avatarShape: "blob" as const,
      avatarColor: "violet" as const,
    }
  );
}

/** Picks a short, non-colliding starting name from a user description (editable before creating). */
function suggestBotName(description: string, bots: readonly Bot[], language: string): string {
  const taken = new Set(bots.map((bot) => bot.name.trim().toLocaleLowerCase()));
  const text = description.trim();
  let candidate = "";
  if (language === "zh") {
    const cleaned = text.replace(/^(?:帮我|请帮我|帮着|负责|用来|一个|做|写|运营)/, "").trim();
    const firstCjk = cleaned.match(/[\u4e00-\u9fff]/)?.[0];
    candidate = firstCjk ? `小${firstCjk}` : "小助";
  } else {
    const word = text
      .split(/\s+/)
      .map((w) => w.replace(/[^A-Za-z]/g, ""))
      .find(
        (w) =>
          w.length >= 3 &&
          !["help", "with", "that", "this", "for", "and", "the"].includes(w.toLocaleLowerCase()),
      );
    candidate = word ? `${word[0]?.toUpperCase() ?? ""}${word.slice(1).toLowerCase()}` : "Helper";
  }
  if (!taken.has(candidate.toLocaleLowerCase())) return candidate;
  for (let i = 2; i < 50; i += 1) {
    const numbered = `${candidate} ${i}`;
    if (!taken.has(numbered.toLocaleLowerCase())) return numbered;
  }
  return "";
}

/** "New Bot": a built-in role, or a described custom (text or image) Bot. */
export function useNewBot(onCreated?: (bot: Bot) => void) {
  const { peer } = useRpc();
  const { navigate } = useNavigation();
  const { language, settings } = useSettings();
  const data = useWorkspace();
  const catalog = useCatalog();
  const [category, setCategory] = useState<BotCategory>("chat");
  const images = useImageCatalog(undefined, category === "image");
  const [imageChoice, setImageChoice] = useState("");
  const defaults = settings?.defaultModel;
  const task = useAction();
  const [role, setRoleState] = useState<BuiltinRoleView | "custom">();
  const [suggestedRole, setSuggestedRole] = useState<BuiltinRoleView>();
  const videos = useVideoCatalog(role === "custom");
  const [videoChoice, setVideoChoice] = useState<ModelPreference>();
  const [description, setDescription] = useState("");
  const [appearance, setAppearance] = useState(() => rollAppearance(data.bots));
  const [name, setName] = useState("");
  const [persona, setPersona] = useState("");
  const [norms, setNorms] = useState("");
  const [choice, setChoice] = useState<string>();
  const [thinkingChoice, setThinking] = useState<Bot["thinkingLevel"]>();
  const [longWait, setLongWait] = useState(false);

  useEffect(() => {
    setLongWait(false);
    if (!task.busy) return;
    const timer = window.setTimeout(() => setLongWait(true), 5_000);
    return () => window.clearTimeout(timer);
  }, [task.busy]);

  // Auto-select the first available image model when the user turns on "It mainly generates images".
  useEffect(() => {
    if (category === "image" && !imageChoice && images.models[0]) {
      setImageChoice(JSON.stringify([images.models[0].provider, images.models[0].id]));
    }
  }, [category, imageChoice, images.models]);

  const preference =
    thinkingChoice ??
    (defaults?.thinkingPreference === undefined
      ? defaults?.thinkingLevel
      : defaults.thinkingPreference) ??
    null;
  const value = choice ?? (defaults ? JSON.stringify([defaults.provider, defaults.id]) : "");
  const selectedModel = catalog.models.find(
    (model) => JSON.stringify([model.provider, model.id]) === value,
  );
  const thinking = selectedModel ? normalizedThinking(selectedModel, preference) : "off";
  const selectedImageModel = images.models.find(
    (model) => JSON.stringify([model.provider, model.id]) === imageChoice,
  );
  const uncertain = task.error === "workspace.createUncertain";

  const setRole = (next: BuiltinRoleView | "custom" | undefined) => {
    if (task.busy) return;
    if (!uncertain) task.setError(undefined);
    setRoleState(next);
  };

  const enterCustom = (initialDescription?: string, matchedRole?: BuiltinRoleView) => {
    if (task.busy) return;
    if (!uncertain) task.setError(undefined);
    const desc = (initialDescription ?? description).trim();
    if (initialDescription !== undefined) setDescription(initialDescription);
    setSuggestedRole(matchedRole);
    if (!name.trim() && desc) {
      setName(suggestBotName(desc, data.bots, language));
    }
    setRoleState("custom");
  };

  const createBot = () => {
    const model = category === "image" ? selectedImageModel : selectedModel;
    if (!peer || !model || !description.trim() || uncertain) return;
    void task
      .run(
        () =>
          peer.call(
            "bots.create",
            {
              description: description.trim(),
              ...(name.trim() ? { name: name.trim() } : {}),
              ...(category === "chat" && persona.trim() ? { systemPrompt: persona.trim() } : {}),
              ...(category === "chat" && norms.trim() ? { norms: norms.trim() } : {}),
              category,
              ...appearance,
              model: { provider: model.provider, id: model.id },
              ...(videoChoice ? { defaultVideoModel: videoChoice } : {}),
              ...(category === "chat" && preference !== null ? { thinkingLevel: preference } : {}),
            },
            { timeoutMs: 120_000 },
          ),
        (error) =>
          error instanceof RpcError && error.code === RpcErrorCodes.botNameTaken
            ? "builtin.custom.nameTaken"
            : actionError(error),
      )
      .then((bot) => {
        if (!bot) return;
        if (onCreated) onCreated(bot);
        else navigate({ name: "chat", botId: bot.id });
        void data.refresh();
      });
  };

  return {
    data,
    catalog,
    appearance,
    reroll: () => setAppearance((previous) => rollAppearance(data.bots, previous)),
    category,
    setCategory,
    images,
    imageChoice,
    setImageChoice,
    selectedImageModel,
    videos,
    videoChoice,
    setVideoChoice,
    task,
    role,
    setRole,
    suggestedRole,
    enterCustom,
    description,
    setDescription,
    name,
    setName,
    persona,
    setPersona,
    norms,
    setNorms,
    value,
    thinking,
    selectedModel,
    changeModel: (value: string, level?: Bot["thinkingLevel"]) => {
      setChoice(value);
      if (level !== undefined) setThinking(level);
    },
    longWait,
    uncertain,
    createBot,
  };
}

export type NewBotState = ReturnType<typeof useNewBot>;
