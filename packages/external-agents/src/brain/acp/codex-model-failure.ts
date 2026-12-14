/** Consume only the stable refusal wording and a model identifier, never the surrounding text. */
export function codexModelFailure(
  remoteMessage: string,
  stderr: string,
  current: string | undefined,
) {
  const refused =
    /\b(?:the\s+)?['"`]([a-z\d][a-z\d._/-]{0,119})['"`] model is not supported when using Codex/i.exec(
      remoteMessage,
    )?.[1] ??
    /\b(?:the\s+)?['"`]([a-z\d][a-z\d._/-]{0,119})['"`] model is not supported when using Codex/i.exec(
      stderr,
    )?.[1];
  const missing = codexMissingModel(stderr, current);
  const rejected = refused ?? missing;
  return rejected ? { rejected, missing } : undefined;
}

export function codexMissingModel(stderr: string, current?: string | null) {
  return [
    ...stderr.matchAll(/\bModel metadata for ['"`]([a-z\d][a-z\d._/-]{0,119})['"`] not found\b/gi),
  ]
    .map((match) => match[1])
    .findLast((id) => id && (!current || id === current));
}

/** The adapter may return a generic JSON-RPC label with the agent's reason in data. */
export function codexFailureText(message: string, data: unknown) {
  if (!data || typeof data !== "object") return message;
  const detail = data as Record<string, unknown>;
  return [message, detail.message, detail.additionalDetails, detail.details]
    .filter((part): part is string => typeof part === "string")
    .map((part) => part.slice(0, 1000))
    .join("\n");
}
