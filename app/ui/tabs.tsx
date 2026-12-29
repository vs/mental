import { X } from "lucide-react";
import {
  type ComponentPropsWithRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
} from "react";
import { flushSync } from "react-dom";

const PAGE_ID = "open-page";

/** How a tab looks in the list, whatever view its page holds. */
export interface TabLook {
  id: string;
  name: string;
  /** Tells it apart from tabs of the same name. */
  detail: { whole: string; short: string } | undefined;
  marks: string[];
  title: string;
  lasting: boolean;
  deleted: boolean;
}

interface TabActions {
  onSelect: (id: string) => void;
  onKeep: (id: string) => void;
  onClose: (id: string) => void;
}

export function TabList(
  props: TabActions & {
    label: string;
    tabs: TabLook[];
    selected: string | undefined;
    /** Take the focus once the last tab is closed; the first that is there. */
    focusAfterLast: RefObject<HTMLElement | null>[];
  },
) {
  const { label, tabs, selected, focusAfterLast, onSelect, onKeep } = props;
  const handle = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const whole = handle.current?.parentElement;
    if (selected) whole?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  if (tabs.length === 0) return null;

  function close(id: string) {
    flushSync(() => props.onClose(id));
    const targets = [handle, ...focusAfterLast];
    targets.find(({ current }) => current)?.current?.focus();
  }

  return (
    <div role="tablist" aria-label={label} className="tabs">
      {tabs.map((tab) => (
        <TabHandle
          key={tab.id}
          handleRef={tab.id === selected ? handle : undefined}
          tab={tab}
          selected={tab.id === selected}
          onSelect={onSelect}
          onKeep={onKeep}
          onClose={close}
        />
      ))}
    </div>
  );
}

function TabHandle(
  props: TabActions & {
    handleRef: RefObject<HTMLDivElement | null> | undefined;
    tab: TabLook;
    selected: boolean;
  },
) {
  const { selected } = props;
  const { id, name, detail, marks, title, lasting, deleted } = props.tab;
  const label = detail ? `${name} ${detail.whole}` : name;

  function press(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Enter") props.onKeep(id);
    else if (event.key === "Delete") props.onClose(id);
    else focusTabAfter(event);
  }

  return (
    <div role="presentation" className={selected ? "tab selected" : "tab"}>
      <div
        ref={props.handleRef}
        role="tab"
        id={selected ? `${PAGE_ID}-tab` : undefined}
        aria-selected={selected}
        aria-controls={selected ? PAGE_ID : undefined}
        tabIndex={selected ? 0 : -1}
        className={lasting ? undefined : "temporary"}
        aria-label={[label, ...marks].join(" ")}
        title={title}
        onFocus={() => props.onSelect(id)}
        onClick={() => props.onSelect(id)}
        onDoubleClick={() => props.onKeep(id)}
        onKeyDown={press}
      >
        <span className={deleted ? "deleted" : undefined}>{name}</span>
        {detail && <span className="tab-detail"> {detail.short}</span>}
        {marks.map((mark) => (
          <span key={mark} className="tab-detail">
            {` ${mark}`}
          </span>
        ))}
      </div>
      <button
        type="button"
        className="tab-close"
        tabIndex={-1}
        aria-label={`Close ${label}`}
        onClick={() => props.onClose(id)}
      >
        <X size={14} />
      </button>
    </div>
  );
}

function focusTabAfter(event: KeyboardEvent<HTMLElement>): void {
  const list = event.currentTarget.closest("[role=tablist]") as HTMLElement;
  const tabs = [...list.querySelectorAll<HTMLElement>("[role=tab]")];
  const from = tabs.indexOf(event.currentTarget);
  const target = {
    ArrowLeft: tabs.at(from - 1),
    ArrowRight: tabs[(from + 1) % tabs.length],
    Home: tabs[0],
    End: tabs.at(-1),
  }[event.key];
  if (!target) return;
  event.preventDefault();
  target.focus();
}

/** The page of the tab selected: where its view is, and below it the view. */
export function TabPage(
  props: ComponentPropsWithRef<"div"> & {
    /** Buttons before the trail. */
    controls: ReactNode;
    trail: string[];
    /** What the view has to say of what it shows, after the trail. */
    remark: ReactNode;
  },
) {
  const { controls, trail, remark, children, ...panel } = props;
  const above = trail.slice(0, -1).map((part) => `${part} / `);
  return (
    <div
      {...panel}
      role="tabpanel"
      id={PAGE_ID}
      aria-labelledby={`${PAGE_ID}-tab`}
      className="tab-page"
    >
      <div className="page-top">
        <div>{controls}</div>
        <p className="trail">
          <span>{above.join("")}</span>
          <b>{trail.at(-1)}</b>
        </p>
        <div className="remark">{remark}</div>
      </div>
      {children}
    </div>
  );
}
