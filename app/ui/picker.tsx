import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { restoreLostFocus, useRestoreLostFocusAfter } from "./lost-focus.ts";
import { isShortcut, revealActive, useKeptPlace } from "./rows-in-sight.ts";

const ROW_PITCH = 30;

export interface PickerItem<Value> {
  key: string;
  /** What choosing it gives. */
  value: Value;
  /** What a screen reader says for it. */
  spoken: string;
  shown: ReactNode;
}

/** The best first. */
interface PickerItems<Value> {
  /** Where another one is typed by now, these stay until its own are there. */
  query: string;
  items: PickerItem<Value>[];
  /** The item that the arrows reached stays without being listed, unless gone. */
  isGone: (value: Value) => boolean;
}

interface PickerProps<Value> {
  label: string;
  placeholder: string;
  query: string;
  onQuery: (query: string) => void;
  found: PickerItems<Value>;
  /** Whether better items can still come. */
  isBusy: boolean;
  status: string;
  /** The picker is closed by then. */
  onChoose: (value: Value) => void;
  onClose: () => void;
  /** What takes the focus if what had it before is gone. */
  focusAfterwards: RefObject<HTMLElement | null>[];
  /** Below the status. */
  children: ReactNode;
}

/** A query over a list to choose one thing from, above the rest of the page. */
export function Picker<Value>(props: PickerProps<Value>) {
  const { label, query, found, isBusy } = props;
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const { dialog, close } = useModal(props.onClose, props.focusAfterwards);
  const picking = usePicking(props, close);
  const { list, items, active } = picking;
  useEffect(() => restoreLostFocus(input));

  return (
    <dialog ref={dialog} closedby="any" className="picker" aria-label={label}>
      <search
        onKeyDown={picking.press}
        onClick={({ target }) => {
          const row = (target as Element).closest<HTMLElement>("[data-row]");
          picking.choose(items[Number(row?.dataset.row)]);
        }}
      >
        <input
          ref={input}
          role="combobox"
          aria-label={label}
          aria-expanded={items.length > 0}
          aria-controls={id}
          aria-autocomplete="list"
          aria-activedescendant={items[active] && `${id}-${active}`}
          placeholder={props.placeholder}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => picking.type(event.target.value)}
          onBlur={picking.waitNoMore}
        />
        <PickerList
          key={found.query}
          ref={list}
          id={id}
          label={label}
          isBusy={isBusy}
          items={items}
          active={active}
          isReached={picking.isReached}
          scrolling={picking.scrolling}
        />
      </search>
      <footer {...picking.scrolling}>
        <p role="status">{props.status}</p>
        {props.children}
      </footer>
    </dialog>
  );
}

/** What typing, the arrows, Enter and a click do. */
function usePicking<Value>(props: PickerProps<Value>, close: () => void) {
  const { query, onQuery, found, isBusy, onChoose } = props;
  const list = useRef<HTMLDivElement>(null);
  const { items, active, isReached, reach } = useReached(found);
  const isNewest = found.query === query;

  function choose(item: PickerItem<Value> | undefined) {
    if (!item) return;
    close();
    onChoose(item.value);
  }
  const first = isNewest ? items[0] : undefined;
  const wish = useWishForFirst(first !== undefined, isBusy, () =>
    choose(first),
  );

  function press(event: KeyboardEvent) {
    if (isShortcut(event) || event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && !event.repeat) {
      // What has the focus once the picker is closed isn't pressed too.
      event.preventDefault();
      if (isNewest && items[active]) choose(items[active]);
      else wish(true);
    }
    const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    wish(false);
    flushSync(() => reach(active + step));
    revealActive(list);
  }

  function type(text: string) {
    wish(false);
    onQuery(text);
  }
  const waitNoMore = () => wish(false);
  return {
    list,
    items,
    active,
    isReached,
    choose,
    press,
    type,
    waitNoMore,
    /** Only the user's: the browser scrolls too, where the content shrinks. */
    scrolling: { onWheel: waitNoMore, onPointerDown: waitNoMore },
  };
}

/** Closing it gives the focus back to what had it. */
function useModal(
  onClose: () => void,
  focusAfterwards: RefObject<HTMLElement | null>[],
) {
  const dialog = useRef<HTMLDialogElement>(null);
  const tellClosed = useEffectEvent(onClose);
  useRestoreLostFocusAfter(true, ...focusAfterwards);
  useLayoutEffect(() => {
    const shown = dialog.current as HTMLDialogElement;
    const listen = () => tellClosed();
    shown.showModal();
    shown.addEventListener("close", listen);
    return () => {
      shown.removeEventListener("close", listen);
      shown.close();
    };
  }, []);
  return { dialog, close: () => dialog.current?.close() };
}

/** The item that the arrows reached, or the first. */
function useReached<Value>(newest: PickerItems<Value>) {
  const { query, items: found, isGone } = newest;
  const [held, setHeld] = useState<{
    query: string;
    item: PickerItem<Value>;
  }>();
  const isKept = held?.query === query && !isGone(held.item.value);
  const reached = isKept ? held.item : undefined;
  const items = useMemo(() => {
    const isListed = found.some(({ key }) => key === reached?.key);
    return reached && !isListed ? [...found, reached] : found;
  }, [found, reached]);
  const active = items.findIndex(({ key }) => key === reached?.key);
  return {
    items,
    active: Math.max(active, 0),
    isReached: reached !== undefined,
    reach(index: number) {
      const item = items[index];
      if (item) setHeld({ query, item });
    },
  };
}

/**
 * Enter before the first item is there chooses it once it is, unless taken back
 * or none comes.
 */
function useWishForFirst(isThere: boolean, isBusy: boolean, grant: () => void) {
  const [isWished, setWished] = useState(false);
  const end = useEffectEvent(() => {
    setWished(false);
    grant();
  });
  useEffect(() => {
    if (isWished && (isThere || !isBusy)) end();
  }, [isWished, isThere, isBusy]);
  return setWished;
}

function PickerList(props: {
  ref: RefObject<HTMLDivElement | null>;
  id: string;
  label: string;
  isBusy: boolean;
  items: PickerItem<unknown>[];
  active: number;
  isReached: boolean;
  scrolling: { onWheel: () => void; onPointerDown: () => void };
}) {
  const { ref, id, items, active, isReached } = props;
  const indexes = useMemo(
    () => new Map(isReached ? items.map(({ key }, at) => [key, at]) : []),
    [isReached, items],
  );
  useKeptPlace(ref, ROW_PITCH, { rows: items, indexes, active });
  return (
    <div
      ref={ref}
      id={id}
      role="listbox"
      aria-label={props.label}
      aria-busy={props.isBusy}
      tabIndex={-1}
      className="picker-list scrolls-rows"
      // The browser keeps the place of the rows, where no row is kept.
      style={{ overflowAnchor: isReached ? "none" : "auto" }}
      {...props.scrolling}
      onMouseDown={(event) => event.preventDefault()}
    >
      {items.map((item, at) => (
        <PickerRow
          key={item.key}
          id={`${id}-${at}`}
          index={at}
          item={item}
          isActive={at === active}
        />
      ))}
    </div>
  );
}

function PickerRow(props: {
  id: string;
  index: number;
  item: PickerItem<unknown>;
  isActive: boolean;
}) {
  const { id, index, item, isActive } = props;
  return (
    <div
      id={id}
      data-row={index}
      role="option"
      aria-label={item.spoken}
      aria-selected={isActive}
      title={item.spoken}
      tabIndex={-1}
      className={isActive ? "picker-row active" : "picker-row"}
      style={{ height: ROW_PITCH }}
    >
      {item.shown}
    </div>
  );
}
