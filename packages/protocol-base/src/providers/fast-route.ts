/**
 * The model "Faster" sends requests to: the exact snapshot its two providers were tested with. A
 * newer snapshot may not be served by them at all.
 */
export const FAST_ROUTE_MODEL = {
  provider: "openrouter",
  id: "deepseek/deepseek-v4.1-flash-1214",
} as const;

/** What OpenRouter accounts start on; it moves to newer versions, except while "Faster" is on. */
export const FAST_ROUTE_ALIAS = "~deepseek/deepseek-flash-latest";

/** Whether "Faster" applies to this chosen model. */
export function isFastRouteModel(
  model: { provider?: string | null; id?: string | null } | null | undefined,
): boolean {
  return (
    model?.provider === FAST_ROUTE_MODEL.provider &&
    (model.id === FAST_ROUTE_MODEL.id || model.id === FAST_ROUTE_ALIAS)
  );
}

/** Whether "Faster" is on: it usually costs more, so only the user's own choice turns it on. */
export function fastRouteOn(settings: { fastRoute?: boolean } | null | undefined): boolean {
  return settings?.fastRoute === true;
}
