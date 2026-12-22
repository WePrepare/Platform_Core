/** What a refusal says, in words. FastAPI's `detail` is a sentence for most
 *  refusals but a list of field errors for a 422 (and an object where a
 *  module sends one); passed through as it was, a student read "422: [object
 *  Object]". */
/** What a student reads when a service is down or crashed and said nothing of its own: the proxy's or the server's
 *  stock reason phrase ("Internal Server Error", "Bad Gateway"…), which a person cannot act on. A server fault whose
 *  detail says something real is left alone (M07 says "the coding service did not answer"). */
export const SERVICE_DID_NOT_ANSWER = "This part of the platform didn't answer just now. Try again in a moment.";

const STOCK_PHRASES = new Set(["internal server error", "bad gateway", "service unavailable", "gateway timeout", "server error"]);

/** The plain sentence for a 5xx that carries no detail of its own; `null` when the detail should stand. */
export function plainServerFault(status: number, detail: string): string | null {
  if (status < 500) return null;
  const said = detail.trim().toLowerCase();
  return said === "" || STOCK_PHRASES.has(said) ? SERVICE_DID_NOT_ANSWER : null;
}

export function detailOf(body: unknown, fallback: string): string {
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string" && detail) return detail;
  if (Array.isArray(detail)) {
    const said = detail
      .map((d) => (typeof d === "string" ? d : (d as { msg?: unknown } | null)?.msg))
      .filter((m): m is string => typeof m === "string" && m.length > 0);
    if (said.length) return said.join("; ");
  }
  if (detail && typeof detail === "object") {
    const message = (detail as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return fallback;
}
