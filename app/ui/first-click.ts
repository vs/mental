import type { MouseEvent } from "react";

/**
 * The later click of a double click would do what the button does after the
 * first, such as start a build that it canceled, or press the button that took
 * its place. A key's click counts none.
 */
export const onFirstClick = (act: () => void) => (event: MouseEvent) => {
  if (event.detail <= 1) act();
};
