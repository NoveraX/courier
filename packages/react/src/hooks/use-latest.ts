/* A namespace import, not named hooks: the package entry is reachable from
   Server Components, and Next.js refuses to build a server module that names
   a client-only hook such as useState among its imports. */
import * as React from "react";

/**
 * A ref holding the latest value a component rendered with, set once that
 * render commits: never during render, which React may throw away and the
 * React Compiler may skip. What runs outside render reads it — a stream's
 * listener, a query's function — and finds what the component last
 * committed: a new handler applies without anything being opened again.
 *
 * @param value - The value this render has
 * @returns The ref, the same one every render
 * @example
 * ```ts
 * const mapperRef = useLatest(options.mapper);
 * useQuery({ queryKey, queryFn: async () => mapperRef.current(await load()) });
 * ```
 */
export function useLatest<TValue>(value: TValue): { readonly current: TValue } {
  const ref = React.useRef(value);
  React.useInsertionEffect(() => {
    ref.current = value;
  });
  return ref;
}
