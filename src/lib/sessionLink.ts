/** Only a development server may select a session from a bookmarked URL. */
export function demoLink(search: string, dev: boolean) {
  const params = new URLSearchParams(dev ? search : "");
  return { asRole: params.get("as"), candidate: params.get("candidate") };
}
