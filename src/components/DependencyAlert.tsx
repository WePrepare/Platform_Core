/**
 * Missing-module alerts.
 *
 * When an upstream module is not running, the feature that needed it is
 * switched off — but never silently. The student sees which part is missing,
 * which module it needs, and that the rest of the page is unaffected.
 *
 * This is Rule 1 ("the user is never confused about what is happening") and
 * Rule 2 ("a missing input is never a low score") applied to services. An
 * empty box teaches a student that the product is broken; a sentence teaches
 * them that one piece is unavailable and the rest is trustworthy.
 */

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { browserRetryEnv, startRetry } from "../lib/retry";
import { Icon, type IconName } from "./Icon";

export interface DegradedFeature {
  feature: string;
  needs_module: string;
  needs_module_name: string;
  explanation: string;
}

export interface DependencyStatus {
  module_id: string;
  name: string;
  available: boolean;
  required: boolean;
  reason: string;
  on_missing: string;
  base_url: string;
  checked_at: string;
  detail: string;
}

/**
 * Page-level banner listing everything currently switched off.
 *
 * Render near the top, above the affected sections. Renders nothing when
 * nothing is degraded, so it is always safe to include.
 */
export function DependencyAlert({
  degraded,
  compact = false,
}: {
  degraded: DegradedFeature[] | undefined;
  compact?: boolean;
}) {
  const headingId = useId();
  if (!degraded || degraded.length === 0) return null;

  return (
    // Calm, not amber (24 Dec audit, A44): reported's amber is an evidence state ("Partly correct"), and an
    // outage is not the student's doing.
    <section aria-labelledby={headingId} className="rounded-xl border border-line bg-surface p-4">
      {/*
        `h3`, not `h2`. This banner is rendered INSIDE a page section that is
        already an `h2`, so a second `h2` put a sibling where a child belongs and
        the document outline stopped matching the page. It is a note about the
        section it sits in, not a peer of it.
      */}
      <h3
        id={headingId}
        className="flex items-center gap-2 text-sm font-medium text-ink"
      >
        <Icon name="clock" size={15} className="text-ink-soft" />
        {degraded.length === 1
          ? "One part of this page isn't answering right now"
          : `${degraded.length} parts of this page aren't answering right now`}
      </h3>

      {!compact && (
        <p className="mt-1 text-xs text-ink-soft">
          Everything else here works. We'd rather tell you what's missing than quietly show you less.
        </p>
      )}

      <ul className="mt-2 space-y-1.5">
        {degraded.map((d) => (
          <li key={`${d.needs_module}-${d.feature}`} className="text-sm">
            <span className="font-medium text-ink">{d.feature}</span>
            {/* The service by its name, never its module number (A44: no codes a student can't use). */}
            <span className="text-ink-soft">: it needs the {d.needs_module_name}, which isn't answering.</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Inline replacement for a single section that could not be built.
 *
 * Use this *in place of* the section, not next to an empty one — a gap with no
 * explanation is the failure mode this component exists to prevent.
 */
export function DegradedSection({
  title,
  icon,
  needs,
  children,
}: {
  title: string;
  icon?: string;
  needs: DegradedFeature | { needs_module: string; needs_module_name: string };
  children?: ReactNode;
}) {
  return (
    <section className="rounded-lg border border-line bg-surface p-4">
      <h2 className="text-sm font-semibold text-ink-soft">
        {icon && <span aria-hidden>{icon} </span>}
        {title}
      </h2>
      <p className="mt-1 text-sm text-ink-soft">
        Not answering right now: this needs the <strong className="text-ink">{needs.needs_module_name}</strong>.
      </p>
      {children && <div className="mt-2 text-sm text-ink-soft">{children}</div>}
    </section>
  );
}

/**
 * Retry a failed read on its own while `down` (24 Dec audit, A44): at 2, 10, 30, then every 60 s, one try in
 * flight, paused while the tab is hidden. Hand it reads only, never a write. `read` resolves truthy when the
 * service answered, e.g. `() => query.refetch().then((r) => !r.isError)`.
 */
export function useRetryWhileDown(read: () => unknown, down: boolean): { trying: boolean; now: () => void } {
  const [trying, setTrying] = useState(false);
  const readRef = useRef(read);
  readRef.current = read;
  const loop = useRef<ReturnType<typeof startRetry> | null>(null);
  useEffect(() => {
    if (!down) return undefined;
    const l = startRetry(() => readRef.current(), browserRetryEnv(), () => setTrying(l.trying()));
    loop.current = l;
    return () => {
      l.stop();
      loop.current = null;
      setTrying(false);
    };
  }, [down]);
  return { trying, now: () => loop.current?.now() };
}

/**
 * The one outage pattern (24 Dec audit, A44), in GD Arena's design: what isn't answering, one true sentence on
 * what still works, one way on, and a quiet automatic retry. Never a status code and never red: red is for the
 * student's own destructive actions. Use it in place of the part that failed, never next to an empty one.
 */
export function ServiceDown({
  feature,
  title,
  stillWorks,
  action,
  onRetry,
  icon = "clock",
  compact = false,
  className = "",
}: {
  /** What the student was trying to use: "Live coding", "Today in AI". */
  feature: string;
  /** Overrides "{feature} isn't answering right now", e.g. "Your interviews didn't load just now". */
  title?: string;
  /** One sentence on what still works. It must be true on that page. */
  stillWorks?: ReactNode;
  /** One way on: a secondary link or button. */
  action?: ReactNode;
  /** The read to try again. Retries run by themselves while this is shown; "Try again" goes now. */
  onRetry?: () => unknown;
  icon?: IconName;
  compact?: boolean;
  className?: string;
}) {
  const retry = useRetryWhileDown(onRetry ?? (() => false), Boolean(onRetry));
  return (
    <section
      role="status"
      aria-live="polite"
      className={`${compact ? "py-2" : "rounded-xl border border-line bg-surface p-5"} ${className}`}
    >
      <p className={`flex items-center gap-2 text-ink ${compact ? "text-sm" : "text-base"}`}>
        <Icon name={icon} size={compact ? 15 : 17} className="shrink-0 text-ink-soft" />
        {title ?? `${feature} isn't answering right now`}
      </p>
      {stillWorks && <p className="mt-1 text-sm text-ink-soft">{stillWorks}</p>}
      {(action || onRetry) && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          {action}
          {onRetry &&
            (retry.trying ? (
              <span className="text-ink-faint">Trying again…</span>
            ) : (
              <button
                type="button"
                onClick={retry.now}
                className="font-medium text-brand underline-offset-4 hover:underline"
              >
                Try again
              </button>
            ))}
        </div>
      )}
    </section>
  );
}

/**
 * Developer-facing dependency table.
 *
 * Mount behind a dev route or an admin page. Answers "why is this page thin?"
 * in one glance instead of a console dig.
 */
export function DependencyTable({ statuses }: { statuses: DependencyStatus[] }) {
  if (statuses.length === 0) {
    return <p className="text-sm text-ink-soft">This module declares no dependencies.</p>;
  }
  return (
    <>
      {/* A phone: one block per dependency. Four columns at 390 px were a
          column of single words, wider than the screen (2026-10-08). */}
      <ul className="divide-y divide-line/60 text-sm md:hidden">
        {statuses.map((s, i) => (
          <li key={`${s.module_id}-${i}`} className="py-2.5">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-medium text-ink">{s.module_id}</span>
              <span className="text-ink-soft">{s.name}</span>
              {s.available ? (
                <span className="rounded-full border border-confirmed/30 bg-confirmed-soft px-2 py-0.5 text-xs text-confirmed">
                  up
                </span>
              ) : (
                <span className="rounded-full border border-reported/30 bg-reported-soft px-2 py-0.5 text-xs text-reported">
                  down
                </span>
              )}
              {s.required && (
                <span className="rounded bg-contested-soft px-1 text-xs text-contested">required</span>
              )}
            </p>
            <p className="mt-1 text-ink-soft">{s.reason}</p>
            <p className="mt-1 text-xs text-ink-faint">
              <span className="font-medium">If missing:</span> {s.on_missing}
            </p>
            <p className="mt-1 break-all text-xs text-ink-faint">
              {s.detail} · {s.base_url || "no base_url"}
            </p>
          </li>
        ))}
      </ul>
    <table className="hidden w-full border-collapse text-sm md:table">
      <thead>
        <tr className="border-b border-line text-left text-xs tracking-wide text-ink-soft uppercase">
          <th className="py-2 pr-3">Module</th>
          <th className="py-2 pr-3">Status</th>
          <th className="py-2 pr-3">Used for</th>
          <th className="py-2">If missing</th>
        </tr>
      </thead>
      <tbody>
        {statuses.map((s, i) => (
          // Position as well as id: one module's /deps can list the same
          // upstream twice (two features need it), and React warned on every
          // render of the shell's System page.
          <tr key={`${s.module_id}-${i}`} className="border-b border-line/60 align-top">
            <td className="py-2 pr-3 whitespace-nowrap">
              <span className="font-medium text-ink">{s.module_id}</span>{" "}
              <span className="text-ink-soft">{s.name}</span>
              {s.required && (
                <span className="ml-1 rounded bg-contested-soft px-1 text-xs text-contested">
                  required
                </span>
              )}
            </td>
            <td className="py-2 pr-3">
              {s.available ? (
                <span className="rounded-full border border-confirmed/30 bg-confirmed-soft px-2 py-0.5 text-xs text-confirmed">
                  up
                </span>
              ) : (
                <span className="rounded-full border border-reported/30 bg-reported-soft px-2 py-0.5 text-xs text-reported">
                  down
                </span>
              )}
              <div className="mt-0.5 text-xs text-ink-faint">{s.detail}</div>
              <div className="text-xs text-ink-faint">{s.base_url || "no base_url"}</div>
            </td>
            <td className="py-2 pr-3 text-ink-soft">{s.reason}</td>
            <td className="py-2 text-ink-soft">{s.on_missing}</td>
          </tr>
        ))}
      </tbody>
    </table>
    </>
  );
}
