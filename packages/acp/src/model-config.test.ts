import { expect, it } from "vitest";
import { defaultModelChoice, extraConfig, thinkingLevels } from "./model-config.ts";
import type { AcpBot, AcpThinkingLevel } from "./types.ts";

const bot: AcpBot = { id: "bot", name: "Bot", isMain: false, thinkingLevel: "max" };
const model = (id: string, thinkingLevels: AcpThinkingLevel[]) => ({
  provider: "test",
  id,
  value: `test/${id}`,
  name: id,
  thinkingLevels,
});
const full = model("full", ["off", "low", "medium", "high", "xhigh", "max"]);
const limited = model("limited", ["off", "low", "medium", "high"]);

it("offers the effective model's levels for an inherited or explicit Bot model", () => {
  const defaults = defaultModelChoice(full);
  const offered = [limited, full];
  const config = extraConfig(bot, offered, defaults, { thinking: true, defaultModel: false });
  expect(config[0]).toMatchObject({
    currentValue: "max",
    options: full.thinkingLevels.map((value, index) => ({
      value,
      name: ["Off", "Low", "Medium", "High", "Extra high", "Max"][index],
    })),
  });
  expect(
    thinkingLevels(
      { ...bot, modelProvider: limited.provider, modelId: limited.id },
      offered,
      defaults,
    ),
  ).toEqual(limited.thinkingLevels);
});

it.each(["max", "xhigh"] as const)(
  "restores %s after changing the default model back",
  (preference) => {
    const fallback = defaultModelChoice(limited, {
      ...defaultModelChoice(full),
      thinkingLevel: preference,
      thinkingPreference: preference,
    });
    expect(fallback).toMatchObject({ thinkingLevel: "high", thinkingPreference: preference });
    expect(defaultModelChoice(full, fallback)).toMatchObject({
      thinkingLevel: preference,
      thinkingPreference: preference,
    });
  },
);
