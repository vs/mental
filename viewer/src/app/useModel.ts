import { useEffect, useRef, useState } from "react";
import type { Snapshot } from "../contract/snapshot.js";
import type { ProjectFile } from "../core/core.js";
import type { ProjectSource } from "../core/source.js";
import { type Loaded, reload } from "../state/reload.js";
import type { Key, Store } from "../state/store.js";
import type { ViewState } from "../state/view.js";

/** How often the source is asked whether the project changed. */
const EVERY_MS = 1000;

/** Builds a snapshot, as the core in its worker does. */
export type Build = (files: readonly ProjectFile[]) => Promise<Snapshot>;

export type Model = {
  loaded: Loaded | null;
  dir: string | null;
  /** What the core said is wrong with the latest files, with the fix. */
  error: string | null;
  /** Why the source does not answer, while it does not. */
  offline: string | null;
  /** A focused element the latest model no longer has. */
  gone: Key | null;
};

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * The model of `source`, kept current: loaded, built, then rebuilt whenever
 * the source's revision changes. A build the core rejects keeps the last
 * model and says why; a source that stops answering is asked again every
 * second. `start` gives the view of the first model. A new `source` or
 * `build` starts over, so callers pass the same ones between renders.
 */
export function useModel(
  source: ProjectSource,
  build: Build,
  start: (store: Store) => { view: ViewState; gone: Key | null },
): [Model, (view: ViewState) => void] {
  const [model, setModel] = useState<Model>({
    loaded: null,
    dir: null,
    error: null,
    offline: null,
    gone: null,
  });
  const current = useRef<Loaded | null>(null);
  const begin = useRef(start);

  useEffect(() => {
    const stop = new AbortController();
    let revision: string | null = null;
    let loadedOnce = false;
    let busy = false;
    current.current = null;
    const update = (next: Partial<Model>) =>
      setModel((model) => ({ ...model, ...next }));

    const load = async () => {
      const files = await source.load(stop.signal);
      revision = files.revision;
      loadedOnce = true;
      let outcome: { snapshot: Snapshot } | { error: string };
      try {
        outcome = { snapshot: await build(files.files) };
      } catch (error) {
        outcome = { error: message(error) };
      }
      const result = reload(current.current, outcome);
      let { loaded, gone } = result;
      if (current.current === null && loaded !== null) {
        const first = begin.current(loaded.store);
        loaded = { store: loaded.store, view: first.view };
        gone = first.gone;
      }
      current.current = loaded;
      update({
        loaded,
        dir: files.dir,
        error: result.error,
        offline: null,
        gone,
      });
    };

    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        if (!loadedOnce) {
          await load();
          return;
        }
        const now = await source.revision(stop.signal);
        if (now === null) {
          clearInterval(timer);
          return;
        }
        update({ offline: null });
        if (now !== revision) await load();
      } catch (error) {
        if (!stop.signal.aborted) update({ offline: message(error) });
      } finally {
        busy = false;
      }
    };

    const timer = setInterval(tick, EVERY_MS);
    tick();
    return () => {
      stop.abort();
      clearInterval(timer);
    };
  }, [source, build]);

  const setView = (view: ViewState) => {
    const shown = current.current;
    if (shown === null) return;
    current.current = { store: shown.store, view };
    setModel((model) => ({ ...model, loaded: current.current, gone: null }));
  };
  return [model, setView];
}
