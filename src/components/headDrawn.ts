/**
 * When a talking head may replace the photo standing in for it (21 Dec 2026).
 *
 * The renderer's `create` resolves before the head's splats are sorted and
 * drawn. Shown then, the tile was the empty office behind the head for ~10 s
 * while the room said "Speaking" (21 Dec live run, #72).
 */

/** How long a head may take to draw before it is shown anyway. */
export const DRAW_WAIT_MS = 30_000;

/** The one thing of the renderer this reads: its viewer's `splatRenderReady`. */
export type Drawable = { viewer?: { splatRenderReady?: boolean } };

/** Resolves once the renderer has drawn the head. A renderer that does not
 *  say resolves at once; one that never does is shown after `waitMs`, as
 *  before this wait existed. `gone` stops the wait when the tile is torn down. */
export function untilDrawn(
  renderer: Drawable,
  gone: () => boolean,
  waitMs: number = DRAW_WAIT_MS,
  everyMs = 100,
): Promise<void> {
  const drawn = (): boolean => renderer.viewer?.splatRenderReady !== false;
  if (drawn()) return Promise.resolve();
  const start = Date.now();
  return new Promise((resolve) => {
    const check = (): void => {
      if (drawn() || gone() || Date.now() - start >= waitMs) resolve();
      else setTimeout(check, everyMs);
    };
    setTimeout(check, everyMs);
  });
}
