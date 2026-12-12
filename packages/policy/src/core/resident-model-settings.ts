/** Host settings may be changed by a paired phone only when it is the host's interface. */
export function allowResidentModelSettings(input: {
  resident: boolean;
  paired: boolean;
  method: string;
  params: unknown;
}): boolean {
  if (!input.resident || !input.paired) return false;
  if (input.method !== "settings.set")
    return [
      "providers.list",
      "providers.setApiKey",
      "providers.test",
      "models.refresh",
      "models.list",
      "customProviders.upsert",
      // Read-only model lists for a custom endpoint, so the phone picks models instead of typing ids.
      "customProviders.fetchModels",
      "customProviders.fetchSavedModels",
    ].includes(input.method);
  if (!input.params || typeof input.params !== "object") return false;
  const params = input.params as Record<string, unknown>;
  return (
    !!params.defaultModel &&
    Object.keys(params).every((key) => key === "defaultModel" || key === "initializeMainBot")
  );
}
