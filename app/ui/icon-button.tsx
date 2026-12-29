import type { MouseEvent, ReactNode, Ref } from "react";

export function IconButton(props: {
  ref?: Ref<HTMLButtonElement>;
  label: string;
  /** The ID of the text that says more of what it does. */
  describedBy?: string;
  /** What else presses it, as the user reads it. */
  shortcut?: string;
  /** Does nothing then, but keeps the focus. */
  disabled?: boolean;
  onClick: (event: MouseEvent) => void;
  children: ReactNode;
}) {
  return (
    <button
      ref={props.ref}
      type="button"
      className="icon-button"
      aria-label={props.label}
      aria-describedby={props.describedBy}
      title={
        props.shortcut ? `${props.label} (${props.shortcut})` : props.label
      }
      aria-disabled={props.disabled}
      onClick={(event) => props.disabled || props.onClick(event)}
    >
      {props.children}
    </button>
  );
}
