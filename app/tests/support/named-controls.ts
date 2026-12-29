import { afterEach, expect } from "vitest";

/** What takes a press or the focus, and what opens over or beside the page. */
const CONTROLS = [
  "a[href], button, input, dialog, aside, [tabindex='0']",
  "[role=tab], [role=tablist], [role=tabpanel], [role=tree], [role=treeitem]",
  "[role=listbox], [role=option], [role=menu], [role^=menuitem]",
  "[role=combobox], [role=textbox]",
].join();

/** However a test left the page, a screen reader can name each control in it. */
afterEach(() => {
  for (const control of document.body.querySelectorAll(CONTROLS)) {
    if (!control.checkVisibility()) continue;
    const start = control.outerHTML.slice(0, 200);
    expect.soft(control, start).toHaveAccessibleName();
  }
});
