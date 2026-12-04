import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { folderSource, type ProjectSource } from "../core/source.js";
import { Breadcrumb } from "../panels/Breadcrumb.js";
import { Code } from "../panels/Code.js";
import { Details } from "../panels/Details.js";
import { Notice } from "../panels/Notice.js";
import { Picture } from "../panels/Picture.js";
import { Search } from "../panels/Search.js";
import { Tree } from "../panels/Tree.js";
import { mapStage } from "../stage/map.js";
import type { Layout, PlacedScene } from "../stage/scene.js";
import type { Loaded } from "../state/reload.js";
import type { Key, Store } from "../state/store.js";
import { related } from "../state/trace.js";
import {
  focusOn,
  fromUrl,
  toggle,
  toUrl,
  type ViewState,
} from "../state/view.js";
import { type Build, useModel } from "./useModel.js";

type Props = {
  source: ProjectSource;
  build: Build;
  layout: Layout;
};

/** The view a page opens on: what its URL names. */
const fromLocation = (store: Store) => fromUrl(globalThis.location.hash, store);

/**
 * The viewer: search and the breadcrumb on top, the tree on the left, the
 * picture in the middle, details and code on the right. The view is in the
 * URL: a new focus is a step that back and forward take; opening a box is
 * not. A folder dropped anywhere on the page is shown instead.
 */
export function App({ source: served, build, layout }: Props) {
  const [source, setSource] = useState<ProjectSource>(served);
  const [model, setView] = useModel(source, build, fromLocation);
  const [scene, setScene] = useState<PlacedScene | null>(null);
  const placed = useRef<{ store: Store; scene: PlacedScene } | null>(null);
  const loaded = model.loaded;

  const show = useCallback(
    (view: ViewState, step: boolean) => {
      setView(view);
      const url = toUrl(view);
      if (url === globalThis.location.hash) return;
      if (step) globalThis.history.pushState(null, "", url);
      else globalThis.history.replaceState(null, "", url);
    },
    [setView],
  );

  useEffect(() => {
    if (loaded === null) return;
    const store = loaded.store;
    const onHash = () => setView(fromUrl(globalThis.location.hash, store).view);
    globalThis.addEventListener("hashchange", onHash);
    return () => globalThis.removeEventListener("hashchange", onHash);
  }, [loaded, setView]);

  useEffect(() => {
    if (loaded === null) return;
    let live = true;
    const kept =
      placed.current?.store === loaded.store ? placed.current.scene : null;
    const show = (next: PlacedScene) => {
      if (live) setScene(next);
    };
    mapStage(loaded.store, loaded.view, layout, kept, show).then((next) => {
      placed.current = { store: loaded.store, scene: next };
      // For profiles and `mise run viewer:bench`: when every container is placed.
      performance.mark("scene-placed");
    });
    return () => {
      live = false;
    };
  }, [loaded, layout]);

  const traced = useMemo(
    () =>
      loaded === null || loaded.view.trace === null
        ? null
        : related(loaded.store, loaded.view.focus, loaded.view.trace),
    [loaded],
  );

  useEffect(() => {
    const over = (event: DragEvent) => event.preventDefault();
    const drop = (event: DragEvent) => {
      event.preventDefault();
      const folder = [...(event.dataTransfer?.items ?? [])]
        .map((item) => item.webkitGetAsEntry())
        .find(
          (entry): entry is FileSystemDirectoryEntry =>
            entry?.isDirectory === true,
        );
      if (folder !== undefined) setSource(folderSource(folder));
    };
    document.addEventListener("dragover", over);
    document.addEventListener("drop", drop);
    return () => {
      document.removeEventListener("dragover", over);
      document.removeEventListener("drop", drop);
    };
  }, []);

  return (
    <div className="app">
      <header className="app-top">
        <h1 className="app-name">Mental</h1>
        {loaded !== null && (
          <>
            <Search
              store={loaded.store}
              onPick={(key) =>
                show(focusOn(loaded.view, loaded.store, key), true)
              }
            />
            <Breadcrumb
              store={loaded.store}
              focus={loaded.view.focus}
              onFocus={(key) =>
                show(focusOn(loaded.view, loaded.store, key), true)
              }
            />
          </>
        )}
      </header>
      <Notice error={model.error} offline={model.offline} gone={model.gone} />
      {loaded === null ? (
        <main className="app-empty">
          <p>
            Loading the model. To show another project, drop its folder here; it
            needs the <code>.mental/</code> that <code>mentalc build</code>{" "}
            writes.
          </p>
        </main>
      ) : (
        <Shown
          loaded={loaded}
          scene={scene}
          traced={traced}
          dir={model.dir}
          show={show}
        />
      )}
    </div>
  );
}

/** The tree, the picture, and the focused node's details and code. */
function Shown({
  loaded,
  scene,
  traced,
  dir,
  show,
}: {
  loaded: Loaded;
  scene: PlacedScene | null;
  traced: ReadonlySet<Key> | null;
  dir: string | null;
  show: (view: ViewState, step: boolean) => void;
}) {
  const { store, view } = loaded;
  const focus = (key: Key) => show(focusOn(view, store, key), true);
  const node = store.node(view.focus);
  return (
    <main className="app-main">
      <nav className="app-tree" aria-label="Tree">
        <Tree
          store={store}
          view={view}
          onFocus={focus}
          onToggle={(key) => show(toggle(view, key), false)}
        />
      </nav>
      <Picture
        scene={scene}
        store={store}
        view={view}
        related={traced}
        onPick={(key) =>
          key === view.focus ? show(toggle(view, key), false) : focus(key)
        }
      />
      <aside className="app-side">
        {node !== undefined && (
          <>
            <Details
              node={node}
              trace={view.trace}
              onTrace={(trace) => show({ ...view, trace }, false)}
            />
            <Code store={store} node={node} dir={dir} onFocus={focus} />
          </>
        )}
      </aside>
    </main>
  );
}
