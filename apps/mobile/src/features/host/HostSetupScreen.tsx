import {
  ApiSchema,
  ARK_AGENT_PLAN_AUTO_MODEL,
  ARK_AGENT_PLAN_ID,
  ARK_AGENT_PLAN_NAME,
  ARK_AGENT_PLAN_URL,
  type CustomProvider,
  type ModelInfo,
  type Provider,
  providerFamily,
  providerPlan,
  sponsorProvider,
} from "@pibot/protocol";
import * as Linking from "expo-linking";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KeyboardAvoidingView, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { MobileKey } from "../../i18n/messages.ts";
import {
  useLinkState,
  useResidentHost,
  useRuntime,
  useSharedText,
  useText,
} from "../../runtime/context.tsx";
import { useAction } from "../../runtime/use-action.ts";
import { space, type } from "../../theme/scale.ts";
import { useColors } from "../../theme/use-theme.ts";
import {
  Banner,
  Button,
  ErrorLine,
  Field,
  FootNote,
  ListCard,
  SectionTitle,
  Segmented,
  Separator,
} from "../../ui/controls.tsx";
import { NavBar, OfflineBanner, TextAction } from "../../ui/headers.tsx";
import { useShowLink } from "../../ui/link-sheet.tsx";
import { SettingRow } from "../../ui/rows.tsx";
import { OptionRow, Radio } from "../../ui/sheet.tsx";
import { useToast } from "../../ui/toast.tsx";
import {
  fetchHostModelIds,
  type HostModelsData,
  loadHostModels,
  refreshOpenRouterCatalog,
  saveHostApiKey,
  saveHostCustomProvider,
  saveHostDefaultModel,
  testHostProvider,
} from "./calls.ts";
import { ModelPickerSheet, ProviderPickerSheet } from "./ProviderPickers.tsx";
import {
  configuredTextModels,
  groupedResidentProviders,
  NEW_CUSTOM_ID,
  OPENROUTER_ID,
  OPENROUTER_KEY_URL,
  OPENROUTER_START_MODEL,
  parseCustomModelIds,
  preferredModelForProvider,
  RESIDENT_CUSTOM_PRESETS,
  residentProviderCatalog,
} from "./presets.ts";

const APIS: readonly CustomProvider["api"][] = ApiSchema.options;
/**
 * Failures a different API format can explain (the endpoint answered, but not to this protocol).
 * A wrong key, billing, rate limits or the network fail every format alike, so those are not retried.
 */
const FORMAT_FAILURES = new Set([
  undefined,
  "provider_error",
  "provider_rejected",
  "no_model",
  "internal",
]);
/** What an empty model field takes from the endpoint; the default picker lists them all. */
const MAX_FETCHED_MODELS = 200;
/** A name for an unnamed endpoint: its host, which is what people call it anyway. */
function hostLabel(baseUrl: string) {
  try {
    return new URL(baseUrl.trim()).hostname || baseUrl.trim();
  } catch {
    // An unparsable URL fails the save's own validation with its plain message.
    return baseUrl.trim();
  }
}

export function HostSetupScreen() {
  const params = useLocalSearchParams<{ mode?: string }>();
  const manage = params.mode === "manage";
  const colors = useColors(),
    t = useText(),
    shared = useSharedText(),
    toast = useToast(),
    showLink = useShowLink(),
    router = useRouter(),
    insets = useSafeAreaInsets(),
    runtime = useRuntime(),
    mobile = useLinkState(),
    resident = useResidentHost();
  const online = mobile.status === "online" && !!mobile.peer;
  const loadAction = useAction("host-setup-load", mobile.peer);
  const writeAction = useAction("host-setup-write", mobile.peer);

  const [data, setData] = useState<HostModelsData>();
  const [selectedProviderId, setSelectedProviderId] = useState<string>(OPENROUTER_ID);
  const [apiKey, setApiKey] = useState("");
  const [customName, setCustomName] = useState("");
  const [customUrl, setCustomUrl] = useState("");
  const [customApi, setCustomApi] = useState<CustomProvider["api"]>("openai-completions");
  const [customModelsText, setCustomModelsText] = useState("");
  const [fetchedIds, setFetchedIds] = useState<string[]>();
  const [customId] = useState(() => crypto.randomUUID());
  const [pickedModelKey, setPickedModelKey] = useState<string>();
  const [freeModelId, setFreeModelId] = useState<string>();
  const [statusBanner, setStatusBanner] = useState<{ tone: "accent" | "danger"; text: string }>();
  const [providerSheet, setProviderSheet] = useState(false);
  const [modelSheet, setModelSheet] = useState(false);

  const reload = useCallback(async () => {
    return loadAction.run(async (signal) => {
      const next = await loadHostModels(runtime, signal);
      signal.throwIfAborted();
      setData(next);
      return next;
    });
  }, [loadAction, runtime]);

  const loadedPeer = useRef<typeof mobile.peer>(undefined);
  useEffect(() => {
    if (!online || loadedPeer.current === mobile.peer) return;
    loadedPeer.current = mobile.peer;
    void reload();
  }, [online, mobile.peer, reload]);

  const catalog = useMemo(
    () =>
      residentProviderCatalog(
        data?.providers ?? [],
        shared("setup.customLabel"),
        shared("models.arkPlan.name"),
      ),
    [data?.providers, shared],
  );
  const grouped = useMemo(() => groupedResidentProviders(catalog), [catalog]);
  const selectedProvider: Provider | undefined = useMemo(
    () =>
      catalog.find((entry) => entry.id === selectedProviderId) ??
      catalog.find((entry) => entry.id === OPENROUTER_ID) ??
      catalog[0],
    [catalog, selectedProviderId],
  );
  const providerNames = useMemo(
    () => new Map(catalog.map((entry) => [entry.id, entry.name])),
    [catalog],
  );
  const availableModels = useMemo(
    () => configuredTextModels(data?.providers ?? [], data?.models ?? []),
    [data?.providers, data?.models],
  );

  // Sync custom provider defaults whenever the chosen provider changes.
  const syncedProviderRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!selectedProvider) return;
    const key = `${selectedProvider.id}:${selectedProvider.baseUrl ?? ""}:${data?.models.length ?? 0}`;
    if (syncedProviderRef.current === key) return;
    syncedProviderRef.current = key;
    setFetchedIds(undefined);
    const preset = RESIDENT_CUSTOM_PRESETS[selectedProvider.id];
    const existingModels = (data?.models ?? [])
      .filter((m) => m.provider === selectedProvider.id && m.input.includes("text"))
      .map((m) => m.id);
    if (selectedProvider.id === NEW_CUSTOM_ID) {
      setCustomName("");
      setCustomUrl("");
      setCustomApi("openai-completions");
      setCustomModelsText("");
    } else if (preset) {
      setCustomName(preset.id === ARK_AGENT_PLAN_ID ? ARK_AGENT_PLAN_NAME : preset.name);
      setCustomUrl(selectedProvider.baseUrl ?? Object.values(preset.urls)[0] ?? "");
      setCustomApi(preset.api);
      setCustomModelsText(
        (existingModels.length ? existingModels : (preset.defaultModels ?? [])).join("\n"),
      );
    } else if (selectedProvider.auth === "custom") {
      setCustomName(selectedProvider.name);
      setCustomUrl(selectedProvider.baseUrl ?? "");
      setCustomApi("openai-completions");
      setCustomModelsText(existingModels.join("\n"));
    }
  }, [selectedProvider, data?.models]);

  // Keep a valid default model picked once models become available.
  const selectedModel: ModelInfo | undefined = useMemo(() => {
    if (!availableModels.length) return undefined;
    if (pickedModelKey) {
      const exact = availableModels.find((m) => `${m.provider}\0${m.id}` === pickedModelKey);
      if (exact) return exact;
    }
    if (manage && data?.mainBot?.modelProvider && data?.mainBot?.modelId) {
      const currentMain = availableModels.find(
        (m) => m.provider === data.mainBot?.modelProvider && m.id === data.mainBot?.modelId,
      );
      if (currentMain) return currentMain;
    }
    return preferredModelForProvider(selectedProvider, availableModels, freeModelId);
  }, [availableModels, pickedModelKey, manage, data?.mainBot, selectedProvider, freeModelId]);

  const chooseProvider = (provider: Provider) => {
    setSelectedProviderId(provider.id);
    setApiKey("");
    setStatusBanner(undefined);
    writeAction.setError(undefined);
    setProviderSheet(false);
  };

  const preset = selectedProvider ? RESIDENT_CUSTOM_PRESETS[selectedProvider.id] : undefined;
  const isArkPlan = selectedProvider?.id === ARK_AGENT_PLAN_ID;
  const isCustomForm = selectedProvider?.auth === "custom";
  const family =
    selectedProvider && selectedProvider.auth !== "custom"
      ? providerFamily(selectedProvider.id)
      : undefined;
  const familyVariants = family
    ? family.variants.filter(([id]) =>
        catalog.some((entry) => entry.id === id && entry.auth === selectedProvider?.auth),
      )
    : [];
  const sponsor = selectedProvider ? sponsorProvider(selectedProvider.id) : undefined;
  const plan = selectedProvider ? providerPlan(selectedProvider.id) : undefined;
  const busy = writeAction.busy || loadAction.busy;

  const openExternal = (url: string) => {
    void Linking.openURL(url).catch(() => showLink(url));
  };

  const runTest = async (providerId: string, modelId?: string, signal?: AbortSignal) => {
    const tested = await testHostProvider(runtime, providerId, modelId, signal);
    signal?.throwIfAborted();
    if (!tested.ok) {
      setStatusBanner({
        tone: "danger",
        text: tested.sharedErrorKey
          ? shared(tested.sharedErrorKey as Parameters<typeof shared>[0])
          : t("hostTestFailed"),
      });
      return false;
    }
    setStatusBanner({
      tone: "accent",
      text:
        tested.verification === "credentials"
          ? t("hostTestPassedCredentials")
          : t("hostTestPassed", { count: tested.modelCount ?? 0 }),
    });
    return true;
  };

  /** A saved endpoint with no new key or URL change is asked through its saved credentials. */
  const modelIdsFromEndpoint = (rawKey: string, signal?: AbortSignal) =>
    fetchHostModelIds(
      runtime,
      selectedProvider &&
        selectedProvider.id !== NEW_CUSTOM_ID &&
        selectedProvider.configured &&
        !rawKey &&
        customUrl.trim() === (selectedProvider.baseUrl ?? "")
        ? { savedProviderId: selectedProvider.id, baseUrl: customUrl.trim(), api: customApi }
        : {
            baseUrl: customUrl.trim(),
            api: customApi,
            ...(rawKey ? { apiKey: rawKey } : {}),
          },
      signal,
    );

  const fetchModels = () => {
    if (!online || !customUrl.trim()) return;
    setStatusBanner(undefined);
    void writeAction.run(async (signal) => {
      try {
        const ids = await modelIdsFromEndpoint(apiKey.trim(), signal);
        signal.throwIfAborted();
        setFetchedIds(ids);
        if (!ids.length) setStatusBanner({ tone: "danger", text: t("hostCustomFetchNone") });
      } catch (error) {
        if (signal.aborted) return;
        setStatusBanner({
          tone: "danger",
          text: t(
            error instanceof Error && error.message === "hostCustomInvalid"
              ? "hostCustomInvalid"
              : "hostCustomFetchFailed",
          ),
        });
      }
    });
  };

  const toggleModelId = (id: string) => {
    const ids = parseCustomModelIds(customModelsText);
    setCustomModelsText(
      (ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id]).join("\n"),
    );
  };

  const saveAndTest = () => {
    if (!selectedProvider || !online) return;
    const rawKey = apiKey.trim();
    // Clear the secret input before awaiting network I/O so it is never retained longer than needed.
    setApiKey("");
    setStatusBanner(undefined);
    void writeAction.run(async (signal) => {
      try {
        let targetProviderId = selectedProvider.id;
        let testModelId: string | undefined;
        let savedFree: string | undefined;
        if (isCustomForm) {
          let ids = isArkPlan ? [ARK_AGENT_PLAN_AUTO_MODEL] : parseCustomModelIds(customModelsText);
          // Nothing typed: take what the endpoint offers, so a phone never has to type model ids.
          if (!ids.length) {
            try {
              ids = (await modelIdsFromEndpoint(rawKey, signal)).slice(0, MAX_FETCHED_MODELS);
            } catch (error) {
              if (signal.aborted) throw error;
              setStatusBanner({ tone: "danger", text: t("hostCustomFetchFailed") });
              return;
            }
            signal.throwIfAborted();
            if (!ids.length) {
              setStatusBanner({ tone: "danger", text: t("hostCustomFetchNone") });
              return;
            }
            setCustomModelsText(ids.join("\n"));
          }
          const name = isArkPlan ? ARK_AGENT_PLAN_NAME : customName.trim() || hostLabel(customUrl);
          const baseUrl = isArkPlan ? ARK_AGENT_PLAN_URL : customUrl.trim();
          const id = selectedProvider.id === NEW_CUSTOM_ID ? customId : selectedProvider.id;
          if (!name || !baseUrl || !ids.length) {
            setStatusBanner({ tone: "danger", text: t("hostCustomInvalid") });
            return;
          }
          if ((preset?.requiresKey || isArkPlan) && !rawKey && !selectedProvider.configured) {
            setStatusBanner({ tone: "danger", text: t("hostKeyInvalid") });
            return;
          }
          const endpoint = (api: CustomProvider["api"]): CustomProvider => ({
            id,
            name,
            baseUrl,
            api,
            ...(rawKey ? { apiKey: rawKey } : {}),
            ...(preset?.compat ? { compat: preset.compat } : {}),
            models: ids.map((modelId) => ({ id: modelId })),
          });
          const saved = await saveHostCustomProvider(
            runtime,
            endpoint(isArkPlan ? "openai-completions" : customApi),
            signal,
          );
          targetProviderId = saved.id;
          setSelectedProviderId(saved.id);
          testModelId = ids[0];
          // People rarely know an endpoint's API format. When the chosen one fails in a way another
          // format can explain, try the others quietly and keep the first that answers; a preset
          // knows its format, so only a hand-entered endpoint is probed. Nothing answering puts the
          // chosen format back, so the test below reports that format's own failure.
          if (!isArkPlan && !preset) {
            const first = await testHostProvider(runtime, saved.id, testModelId, signal);
            signal.throwIfAborted();
            if (!first.ok && FORMAT_FAILURES.has(first.error)) {
              let found: CustomProvider["api"] | undefined;
              for (const api of APIS.filter((value) => value !== customApi)) {
                await saveHostCustomProvider(runtime, { ...endpoint(api), id: saved.id }, signal);
                const probe = await testHostProvider(runtime, saved.id, testModelId, signal);
                signal.throwIfAborted();
                if (probe.ok) found = api;
                if (probe.ok || !FORMAT_FAILURES.has(probe.error)) break;
              }
              if (found) setCustomApi(found);
              else
                await saveHostCustomProvider(
                  runtime,
                  { ...endpoint(customApi), id: saved.id },
                  signal,
                );
            }
          }
        } else {
          if (!rawKey) {
            setStatusBanner({ tone: "danger", text: t("hostKeyInvalid") });
            return;
          }
          const saved = await saveHostApiKey(runtime, selectedProvider.id, rawKey, signal);
          savedFree = saved.freeModel;
          if (savedFree) setFreeModelId(savedFree);
          testModelId =
            savedFree ??
            (selectedProvider.id === OPENROUTER_ID ? OPENROUTER_START_MODEL : undefined);
        }
        signal.throwIfAborted();
        const fresh = await loadHostModels(runtime, signal);
        signal.throwIfAborted();
        setData(fresh);
        const passed = await runTest(targetProviderId, testModelId, signal);
        if (passed) {
          const freshModels = configuredTextModels(fresh.providers, fresh.models);
          const freshProvider = fresh.providers.find((entry) => entry.id === targetProviderId);
          const next = preferredModelForProvider(freshProvider, freshModels, savedFree);
          if (next) setPickedModelKey(`${next.provider}\0${next.id}`);
        }
      } catch (error) {
        if (signal.aborted) return;
        const key = error instanceof Error ? error.message : "";
        if (key === "hostKeyInvalid" || key === "hostCustomInvalid") {
          setStatusBanner({ tone: "danger", text: t(key as MobileKey) });
          return;
        }
        throw error;
      }
    });
  };

  const retestOnly = () => {
    if (!selectedProvider || !online || !selectedProvider.configured) return;
    setStatusBanner(undefined);
    void writeAction.run(async (signal) => {
      const modelId =
        selectedModel?.provider === selectedProvider.id
          ? selectedModel.id
          : selectedProvider.freeModel?.id;
      await runTest(selectedProvider.id, modelId, signal);
    });
  };

  const refreshOpenRouter = () => {
    if (!online) return;
    void writeAction.run(async (signal) => {
      const res = await refreshOpenRouterCatalog(runtime, signal);
      signal.throwIfAborted();
      const fresh = await loadHostModels(runtime, signal);
      signal.throwIfAborted();
      setData(fresh);
      toast(t("hostOpenRouterRefreshed", { count: res.count }));
    });
  };

  const finish = () => {
    if (!selectedModel || !online || !mobile.selectedId) return;
    const computerId = mobile.selectedId;
    void writeAction.run(async (signal) => {
      await saveHostDefaultModel(
        runtime,
        {
          provider: selectedModel.provider,
          modelId: selectedModel.id,
          firstSetup: !manage || resident.setupNeeded,
        },
        signal,
      );
      signal.throwIfAborted();
      runtime.markHostSetupComplete(computerId);
      if (manage && !resident.setupNeeded) {
        toast(t("hostDefaultModelSavedToast"));
        router.back();
      } else {
        toast(t("hostSetupDoneToast"));
        router.dismissTo("/(tabs)/chat");
      }
    });
  };

  const canSaveKey = isCustomForm
    ? isArkPlan
      ? Boolean(apiKey.trim() || selectedProvider?.configured)
      : Boolean(
          customUrl.trim() &&
            (!preset?.requiresKey || apiKey.trim() || selectedProvider?.configured),
        )
    : Boolean(apiKey.trim());

  const showFreeHint =
    !!selectedModel &&
    selectedModel.provider === OPENROUTER_ID &&
    (selectedModel.id === freeModelId || selectedModel.id === selectedProvider?.freeModel?.id);

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.bg }} behavior="padding">
      <NavBar
        title={t(manage ? "hostModelsTitle" : "hostSetupTitle")}
        tint="violet"
        onBack={() => router.back()}
        right={
          !manage ? (
            <TextAction plain title={t("hostSkipForNow")} onPress={() => router.back()} />
          ) : undefined
        }
      />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 24) + 16 }}
      >
        {!online && (
          <View style={{ marginHorizontal: space.page, marginTop: 10 }}>
            <OfflineBanner text={t("hostSetupOffline")} />
          </View>
        )}
        <Text
          style={[
            type.caption,
            { color: colors.text2, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 4 },
          ]}
        >
          {t(manage ? "hostManageLead" : "hostSetupLead")}
        </Text>
        <ErrorLine text={loadAction.error && t("hostSetupLoadFailed")} />
        <ErrorLine text={writeAction.error && t(writeAction.error)} />
        {loadAction.error && (
          <View style={{ paddingHorizontal: space.page, paddingTop: 4 }}>
            <Button title={t("retry")} disabled={!online || busy} onPress={() => void reload()} />
          </View>
        )}

        {/* Step 1: Choose provider */}
        <SectionTitle title={t("hostSetupStep1")} />
        <ListCard>
          <OptionRow
            strong
            title={`OpenRouter · ${t("hostQuickRecommended")}`}
            subtitle={t("hostQuickOpenRouterNote")}
            selected={selectedProvider?.id === OPENROUTER_ID}
            right={<Radio on={selectedProvider?.id === OPENROUTER_ID} />}
            onPress={() => {
              const or = catalog.find((entry) => entry.id === OPENROUTER_ID);
              if (or) chooseProvider(or);
            }}
          />
          <Separator />
          <OptionRow
            strong
            title={shared("models.arkPlan.name")}
            subtitle={t("hostQuickArkNote")}
            selected={selectedProvider?.id === ARK_AGENT_PLAN_ID}
            right={<Radio on={selectedProvider?.id === ARK_AGENT_PLAN_ID} />}
            onPress={() => {
              const ark = catalog.find((entry) => entry.id === ARK_AGENT_PLAN_ID);
              if (ark) chooseProvider(ark);
            }}
          />
          <Separator />
          <SettingRow
            icon="network"
            tint="blue"
            title={
              selectedProvider &&
              selectedProvider.id !== OPENROUTER_ID &&
              selectedProvider.id !== ARK_AGENT_PLAN_ID
                ? selectedProvider.name
                : t("hostQuickOtherTitle")
            }
            hint={t("hostQuickOtherHint")}
            onPress={() => setProviderSheet(true)}
          />
        </ListCard>

        {/* Step 2: Configure key / endpoint and test */}
        {selectedProvider && (
          <>
            <SectionTitle title={t("hostSetupStep2")} />
            <ListCard style={{ padding: 14, gap: 12 }}>
              <View style={{ gap: 4 }}>
                <Text style={[type.rowTitle, { color: colors.text }]}>{selectedProvider.name}</Text>
                {selectedProvider.id === OPENROUTER_ID && (
                  <Button
                    variant="ghost"
                    icon="openwith"
                    title={t("hostGetOpenRouterKey")}
                    style={{ alignSelf: "flex-start", paddingHorizontal: 0 }}
                    onPress={() => openExternal(OPENROUTER_KEY_URL)}
                  />
                )}
                {sponsor && (
                  <View style={{ gap: 4 }}>
                    <Text style={[type.caption, { color: colors.text2 }]}>
                      {shared("models.sponsor.note")}
                    </Text>
                    <Button
                      variant="ghost"
                      icon="openwith"
                      title={shared("models.sponsor.getKey")}
                      style={{ alignSelf: "flex-start", paddingHorizontal: 0 }}
                      onPress={() => openExternal(sponsor.websiteUrl)}
                    />
                  </View>
                )}
                {plan && (
                  <Text style={[type.caption, { color: colors.text2 }]}>
                    {shared("models.planKey", { plan: plan.name })}
                  </Text>
                )}
                {isArkPlan && (
                  <Text style={[type.caption, { color: colors.text2 }]}>
                    {shared("models.arkPlan.note")}
                  </Text>
                )}
              </View>

              {familyVariants.length > 1 && (
                <View style={{ gap: 6 }}>
                  <Text style={[type.caption, { color: colors.text2 }]}>
                    {t("hostProviderRegion")}
                  </Text>
                  <Segmented
                    value={selectedProvider.id}
                    disabled={busy}
                    options={familyVariants.map(([id, region]) => ({
                      value: id,
                      label: shared(`models.region.${region}`),
                    }))}
                    onChange={(nextId) => {
                      const next = catalog.find((entry) => entry.id === nextId);
                      if (next) chooseProvider(next);
                    }}
                  />
                </View>
              )}

              {isCustomForm && !isArkPlan && (
                <>
                  {preset && Object.keys(preset.urls).length > 1 && (
                    <View style={{ gap: 6 }}>
                      <Text style={[type.caption, { color: colors.text2 }]}>
                        {t("hostProviderRegion")}
                      </Text>
                      <Segmented
                        value={
                          Object.entries(preset.urls).find(([, url]) => url === customUrl)?.[0]
                        }
                        disabled={busy}
                        options={Object.keys(preset.urls).map((region) => ({
                          value: region,
                          label: shared(
                            region === "china" ? "models.region.china" : "models.region.global",
                          ),
                        }))}
                        onChange={(region) => {
                          const url = preset.urls[region];
                          if (url) setCustomUrl(url);
                        }}
                      />
                    </View>
                  )}
                  <View style={{ gap: 4 }}>
                    <Text style={[type.caption, { color: colors.text2 }]}>
                      {t("hostCustomNameLabel")}
                    </Text>
                    <Field
                      value={customName}
                      onChangeText={setCustomName}
                      placeholder={t("hostCustomNamePlaceholder")}
                      editable={!busy}
                      maxLength={200}
                    />
                  </View>
                  <View style={{ gap: 4 }}>
                    <Text style={[type.caption, { color: colors.text2 }]}>
                      {t("hostCustomUrlLabel")}
                    </Text>
                    <Field
                      value={customUrl}
                      onChangeText={setCustomUrl}
                      placeholder={t("hostCustomUrlPlaceholder")}
                      editable={!busy}
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="url"
                      maxLength={2048}
                    />
                  </View>
                  <View style={{ gap: 6 }}>
                    <Text style={[type.caption, { color: colors.text2 }]}>
                      {t("hostCustomApiLabel")}
                    </Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {APIS.map((api) => (
                        <Button
                          key={api}
                          variant={customApi === api ? "prim" : "default"}
                          title={shared(`models.custom.api.${api}`)}
                          disabled={busy}
                          onPress={() => setCustomApi(api)}
                        />
                      ))}
                    </View>
                  </View>
                  <View style={{ gap: 4 }}>
                    <Text style={[type.caption, { color: colors.text2 }]}>
                      {t("hostCustomModelsLabel")}
                    </Text>
                    <Field
                      multiline
                      value={customModelsText}
                      onChangeText={setCustomModelsText}
                      placeholder={t("hostCustomModelsPlaceholder")}
                      editable={!busy}
                      autoCapitalize="none"
                      autoCorrect={false}
                      style={{ minHeight: 84 }}
                    />
                    {!isArkPlan && (
                      <View style={{ flexDirection: "row" }}>
                        <Button
                          title={t("hostCustomFetchModels")}
                          disabled={busy || !online || !customUrl.trim()}
                          onPress={fetchModels}
                        />
                      </View>
                    )}
                    {!isArkPlan && !!fetchedIds?.length && (
                      <>
                        <Text style={[type.caption, { color: colors.text2 }]}>
                          {t("hostCustomFetchHint", { count: fetchedIds.length })}
                        </Text>
                        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                          {fetchedIds.slice(0, MAX_FETCHED_MODELS).map((id) => (
                            <Button
                              key={id}
                              variant={
                                parseCustomModelIds(customModelsText).includes(id)
                                  ? "prim"
                                  : "default"
                              }
                              title={id}
                              disabled={busy}
                              onPress={() => toggleModelId(id)}
                            />
                          ))}
                        </View>
                      </>
                    )}
                  </View>
                </>
              )}

              <View style={{ gap: 4 }}>
                <Text style={[type.caption, { color: colors.text2 }]}>{t("hostApiKeyLabel")}</Text>
                <Field
                  value={apiKey}
                  onChangeText={setApiKey}
                  placeholder={t(
                    isCustomForm && !isArkPlan && !preset?.requiresKey
                      ? "hostApiKeyOptionalPlaceholder"
                      : "hostApiKeyPlaceholder",
                  )}
                  secureTextEntry
                  autoCorrect={false}
                  autoCapitalize="none"
                  autoComplete="off"
                  importantForAutofill="no"
                  textContentType="none"
                  editable={online && !busy}
                  maxLength={4096}
                />
                {selectedProvider.configured && (
                  <Text style={[type.caption, { color: colors.text2 }]}>
                    {selectedProvider.keyHint
                      ? t("hostApiKeySavedHint", { hint: selectedProvider.keyHint })
                      : t("hostApiKeySavedNoHint")}
                  </Text>
                )}
                <Text style={[type.caption, { color: colors.text2 }]}>
                  {t("hostApiKeySecurityNote")}
                </Text>
              </View>

              {statusBanner && (
                <Banner
                  tone={statusBanner.tone}
                  icon={statusBanner.tone === "danger" ? "warning" : "check"}
                  text={statusBanner.text}
                />
              )}

              <Button
                size="lg"
                variant="prim"
                title={busy ? t("hostTesting") : t("hostSaveAndTest")}
                disabled={!online || busy || !canSaveKey}
                onPress={saveAndTest}
              />

              {selectedProvider.configured && (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  <Button
                    title={t("hostTestOnly")}
                    disabled={!online || busy}
                    onPress={retestOnly}
                  />
                  {selectedProvider.id === OPENROUTER_ID && (
                    <Button
                      icon="refresh"
                      title={t("hostOpenRouterRefresh")}
                      disabled={!online || busy}
                      onPress={refreshOpenRouter}
                    />
                  )}
                </View>
              )}
            </ListCard>
          </>
        )}

        {/* Step 3: Pick default model */}
        <SectionTitle title={t("hostSetupStep3")} />
        <ListCard>
          {availableModels.length > 0 && selectedModel ? (
            <SettingRow
              icon="rocket"
              tint="teal"
              title={selectedModel.name}
              hint={`${providerNames.get(selectedModel.provider) ?? selectedModel.provider} · ${selectedModel.id}`}
              disabled={busy}
              onPress={() => setModelSheet(true)}
            />
          ) : (
            <View style={{ padding: 14 }}>
              <Text style={[type.caption, { color: colors.text2 }]}>{t("hostNoModelsYet")}</Text>
            </View>
          )}
        </ListCard>
        {showFreeHint && selectedModel && (
          <Text
            style={[type.caption, { color: colors.text2, paddingHorizontal: 20, paddingTop: 8 }]}
          >
            {t("hostFreeModelHint", { name: selectedModel.name })}
          </Text>
        )}

        <View style={{ paddingHorizontal: space.page, paddingTop: 18 }}>
          <Button
            size="lg"
            variant="prim"
            title={t(manage && !resident.setupNeeded ? "hostSaveDefaultModel" : "hostFinishSetup")}
            disabled={!online || busy || !selectedModel}
            onPress={finish}
          />
        </View>
        <FootNote text={t("hostApiKeySecurityNote")} />
      </ScrollView>

      <ProviderPickerSheet
        visible={providerSheet}
        providers={grouped}
        selectedId={selectedProvider?.id}
        onSelect={chooseProvider}
        onClose={() => setProviderSheet(false)}
      />
      <ModelPickerSheet
        visible={modelSheet}
        models={availableModels}
        providerNames={providerNames}
        selectedKey={selectedModel ? `${selectedModel.provider}\0${selectedModel.id}` : undefined}
        onSelect={(model) => {
          setPickedModelKey(`${model.provider}\0${model.id}`);
          setModelSheet(false);
        }}
        onClose={() => setModelSheet(false)}
      />
    </KeyboardAvoidingView>
  );
}
