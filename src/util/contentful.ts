/** Contentful live mode is opt-in via --contentful-live or CONTENTFUL_LIVE. */
export function isContentfulLiveEnabled(
  explicit: boolean | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (explicit !== undefined) return explicit;
  const value = env.CONTENTFUL_LIVE?.toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}
