import type { ModelInfo, Provider } from "@pibot/protocol";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { useSharedText, useText } from "../../runtime/context.tsx";
import { Button, ListCard, SearchField, Separator } from "../../ui/controls.tsx";
import { OptionRow, Radio, Sheet, SheetLabel, SheetText, SheetTitle } from "../../ui/sheet.tsx";
import { RESIDENT_PROVIDER_GROUPS } from "./presets.ts";

export function ProviderPickerSheet({
  visible,
  providers,
  selectedId,
  onSelect,
  onClose,
}: {
  visible: boolean;
  providers: readonly Provider[];
  selectedId?: string;
  onSelect: (provider: Provider) => void;
  onClose: () => void;
}) {
  const t = useText(),
    shared = useSharedText();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const sections = useMemo(() => {
    const filtered = needle
      ? providers.filter(
          (entry) =>
            entry.name.toLowerCase().includes(needle) || entry.id.toLowerCase().includes(needle),
        )
      : providers;
    return RESIDENT_PROVIDER_GROUPS.map((group) => ({
      group,
      items: filtered.filter((entry) => entry.group === group),
    })).filter((section) => section.items.length > 0);
  }, [providers, needle]);

  const close = () => {
    setQuery("");
    onClose();
  };
  return (
    <Sheet visible={visible} onClose={close}>
      <SheetTitle text={t("hostChooseProvider")} />
      <SearchField value={query} onChangeText={setQuery} placeholder={t("hostSearchProviders")} />
      {sections.length === 0 ? (
        <SheetText text={t("hostNoMatchingProviders")} />
      ) : (
        sections.map((section) => (
          <View key={section.group} style={{ gap: 6 }}>
            <SheetLabel text={shared(`models.group.${section.group}`)} />
            <ListCard flush>
              {section.items.map((provider, index) => {
                const selected = provider.id === selectedId;
                return (
                  <View key={`${provider.id}:${provider.auth}`}>
                    {index > 0 && <Separator />}
                    <OptionRow
                      title={provider.name}
                      subtitle={
                        provider.configured
                          ? t("hostProviderConfigured")
                          : shared(
                              provider.auth === "custom" &&
                                ["ollama", "lmstudio", "omlx", "vllm"].includes(provider.id)
                                ? "models.auth.local"
                                : `models.auth.${provider.auth}`,
                            )
                      }
                      selected={selected}
                      right={<Radio on={selected} />}
                      onPress={() => {
                        setQuery("");
                        onSelect(provider);
                      }}
                    />
                  </View>
                );
              })}
            </ListCard>
          </View>
        ))
      )}
      <Button size="lg" title={t("close")} onPress={close} />
    </Sheet>
  );
}

export function ModelPickerSheet({
  visible,
  models,
  providerNames,
  selectedKey,
  onSelect,
  onClose,
}: {
  visible: boolean;
  models: readonly ModelInfo[];
  providerNames: ReadonlyMap<string, string>;
  selectedKey?: string;
  onSelect: (model: ModelInfo) => void;
  onClose: () => void;
}) {
  const t = useText();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    const matched = needle
      ? models.filter(
          (model) =>
            model.name.toLowerCase().includes(needle) ||
            model.id.toLowerCase().includes(needle) ||
            model.provider.toLowerCase().includes(needle) ||
            (providerNames.get(model.provider)?.toLowerCase().includes(needle) ?? false),
        )
      : models;
    // Cap rendered rows inside the sheet; search narrows any large catalog (e.g. OpenRouter).
    return matched.slice(0, 120);
  }, [models, providerNames, needle]);

  const close = () => {
    setQuery("");
    onClose();
  };
  return (
    <Sheet visible={visible} onClose={close}>
      <SheetTitle text={t("hostChooseModel")} />
      <SearchField value={query} onChangeText={setQuery} placeholder={t("hostSearchModels")} />
      {filtered.length === 0 ? (
        <SheetText text={t("hostNoMatchingModels")} />
      ) : (
        <ListCard flush>
          {filtered.map((model, index) => {
            const key = `${model.provider}\0${model.id}`;
            const selected = key === selectedKey;
            return (
              <View key={key}>
                {index > 0 && <Separator />}
                <OptionRow
                  title={model.name}
                  subtitle={`${providerNames.get(model.provider) ?? model.provider} · ${model.id}`}
                  selected={selected}
                  right={<Radio on={selected} />}
                  onPress={() => {
                    setQuery("");
                    onSelect(model);
                  }}
                />
              </View>
            );
          })}
        </ListCard>
      )}
      <Button size="lg" title={t("close")} onPress={close} />
    </Sheet>
  );
}
