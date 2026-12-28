# Design language

Every visual this project makes follows it: diagrams and charts in the docs, images, and the UI. It guides; it isn't a wall. A visual may step outside it for a reason the change states (a chart that needs more series colors, a one-off illustration). What it must not do is drift: a near-copy of a palette color, a second accent, a typeface nobody chose. Something the project will keep using goes into the design language first (`/alpha:update design language`).

The reviewer checks changed visuals against this page, and is shown each color outside the palette in diagrams, SVG and stylesheets to judge: a deliberate exception passes, drift is a finding. `[visuals]` in [principles.toml](principles.toml) lists the files that count as visuals, and the third-party and generated ones that don't.

## Character

Warm, quiet and precise, taken from the logo: a green ball of yarn beside the word Mental. Two themes of one temperature: warm paper for light, warm graphite for dark (a wet stone, with panels as the places where it has dried). One green accent, hairline borders, depth only for floating panels; dense, tool-like layouts with monospace for anything the machine produced (IDs, values, traces).

## Colors

| Name | Value | Use |
|---|---|---|
| background | `#f5f2ea` | page and diagram background in the light theme: warm paper |
| surface | `#ece8dd` | panels and groups, such as a system boundary in a diagram |
| raised | `#fffdf8` | boxes and cards: components, records, steps |
| inset | `#f0ece2` | code blocks and terminal output |
| app-page | `#ffffff` | the page inside the app's tabs, menus and dialogs, in the light theme; the dark theme uses dark-surface |
| text | `#121211` | titles and body text; the page background of the dark theme |
| muted-text | `#625f55` | secondary labels, captions, annotations and the app's focus ring |
| line | `#d9d4c6` | hairline borders, dividers and arrows |
| accent | `#3daf6a` | the green of the logo's yarn: fills of primary actions, with `text` on top, and of a subject other than a box in a diagram, such as a line in a chart, in both themes |
| accent-fill | `#ddf2e5` | the fill behind an accented or selected element |
| selected-text | `#d8fbe4` | the background of selected code and text in the app |
| accent-text | `#1c7a44` | accented text, links, and the outline of the subject of a diagram |
| success | `#1c7a44` | fixed, passed, matched |
| warning | `#8a6a10` | a preemption, an assumption, a heuristic match |
| danger | `#b8443a` | a violation, an illegal write, a failed check |
| info | `#2c6ebd` | neutral highlights and notes |
| dark-background | `#121211` | page background in the dark theme: warm graphite, a wet stone |
| dark-surface | `#1d1d1b` | panels and groups in the dark theme: the stone where it has dried |
| dark-raised | `#282826` | boxes and cards in the dark theme |
| dark-inset | `#0c0c0b` | code blocks and terminal output in the dark theme |
| dark-text | `#f4f3ef` | titles and body text in the dark theme; the word in the logo on dark |
| dark-muted-text | `#a19f98` | secondary labels, captions, annotations and the app's focus ring in the dark theme |
| dark-line | `#383835` | hairline borders, dividers and arrows in the dark theme |
| dark-accent-fill | `#0c3a20` | the fill behind an accented or selected element in the dark theme; the gaps between threads in the logo |
| dark-selected-text | `#0a361d` | the background of selected code and text in the app's dark theme |
| dark-accent-text | `#5ccb87` | accented text and links in the dark theme |
| dark-success | `#5ccb87` | success in the dark theme |
| dark-warning | `#e0b341` | warning in the dark theme |
| dark-danger | `#e8796b` | danger in the dark theme |
| dark-info | `#6fa8e8` | info in the dark theme |
| logo-thread | `#46b773` | the threads that form the M in the logo's yarn ball; nowhere else |
| icon-thread | `#23804a` | the threads that form the M in the app icon; nowhere else |
| chart-series | `oklch(68% .12 230), oklch(68% .12 145), oklch(70% .13 95), oklch(65% .14 45)` | chart series 1 to 4, in that order |

## Typography

Archivo Bold for headings and the wordmark, letter-spacing -0.02em; Archivo Regular for prose and interface text; Cascadia Mono Medium for code, IDs, labels and values; fallbacks system-ui for sans and SF Mono, ui-monospace for mono. In the app, interface text is the system font (`system-ui`), 13 px, or 12 px for small notes and 15 px in the search field of a picker, and code is the system's monospace font (`ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace`), 13 px at weight 400 with line height 1.6, or 12 px with line height 1.45 outside the source itself, as in lists and popups. A formatted page is for reading: its text is 16 px with line height 1.5, in a centered column of at most 700 px with 32 px around it, 16 px between paragraphs and 40 px above a heading; headings are 1.618, 1.462, 1.318, 1.188, 1.076 and 1 times the text, the first at weight 700 and the others at 600; its code keeps the source's size. No font ships with the app: Archivo and Cascadia Mono are for the logo, the website, the docs and diagrams

## Shape

6 px corners on small elements, 9 px on controls, 12 px on cards and panels, 16 px on large frames; hairline low-contrast borders; flat by default, soft layered shadows only on floating panels and popovers; small uppercase labels used sparingly; 150 ms transitions. In the app: 4 px corners on tree rows, 5 or 6 px on buttons, 8 px on the open tab and menus, 12 px on dialogs; tree rows 25 px high, 27 px apart; transitions 120 ms, and none under reduced motion. Tabs and menus are app-page (dark-surface in the dark theme), the sidebar, icon strip and status piece background (dark-raised), the top row surface (dark-background). The line numbers beside the source are softer than other secondary text: muted-text mixed with 14% of app-page (dark-muted-text with 14% of dark-surface). Behind the question that confirms a removal the window is dimmed with black at 40% in both themes; behind a picker it isn't. Selection and hover are a faint overlay of the text color, and the accent is only for primary actions, code, and the links, done tasks and quotes of a formatted page. On such a page, code stands on background (dark-raised) with 6 px corners, a table has hairlines, a quote a 2 px bar in accent, and a done task a filled 16 px box with its check in text, in both themes. A link is underlined, and where it leads stands at the foot of the page, 12 px in the code font on background (dark-raised) with a hairline, while the pointer or the keyboard is on it. An image has no frame, keeps its size and is at most as wide as the column; the text in place of one that isn't shown is italic in muted-text. A callout is a panel with an icon and a title, tinted with 10% of its color: info (dark-info) for a note, accent-text for a tip, warning for a warning, danger for a danger and muted-text for a quote. A name in the source turns into a link while the key that follows it is held: accent-text (dark-accent-text) and underlined. An action's shortcut stands at the right end of its row in a picker or menu, 12 px in muted-text. The focus is quiet: the cursor alone shows that the source has it. A single control, or a text that scrolls, that is reached with the keyboard gets a 2 px ring in muted-text (dark-muted-text), a disabled one in text, always at least 3:1 to what is around it; a list gives that ring to the row that the keyboard is on, a page or a list with nothing in it to its message, and a text field with a border has it in the same color, while the field of a picker keeps its line. Nothing larger is framed: a formatted page has a 2 px line of that color above it instead, and no ring shows after a use of the mouse

## Icons and imagery

Remix Icon line icons at 12 to 24 px; in the app, Lucide line icons, 14 to 18 px, or 12 px for the check of a done task, at stroke 1.75 to 2, and 32 px at 1.25 for an empty page. The logo is the word Mental in Archivo Bold with a yarn ball as tall as the lowercase letters tucked behind the left stem of the M: [logo.svg](../images/logo.svg) on light backgrounds and [logo-dark.svg](../images/logo-dark.svg) on dark ones, both without a ground of their own. Drawn narrower than 480 px, the logo's thin threads blur, so there the small logo takes its place, the same word and ball with fewer, thicker threads: [logo-small.svg](../images/logo-small.svg) and [logo-small-dark.svg](../images/logo-small-dark.svg). The app icon is a square with rounded corners, filled edge to edge with the same yarn: flat threads in accent, a centered M in icon-thread, dark-accent-fill between them, and no ball, shadow or tile of another color, [icon.svg](../images/icon.svg), also for a favicon. The logo files are used as they are: not redrawn, recolored or set in another font. The only decoration is a field of thin parallel lines at 75 degrees, the angle of the M's diagonals, in accent-fill. A video embedded in a page sits in a 16 px frame with a hairline border, and nothing is laid over it but a play button in accent.

## Diagrams and charts

SVG source committed in docs/images/, light theme: groups are surface panels, components are raised boxes with a line-colored hairline, flows are muted arrows, the subject has an accent-fill fill and an accent-text outline; status colors only for findings (danger a violation, warning a preemption or assumption, success fixed); a fixed component keeps its hairline and carries a success disc with a check on its top right corner, never a green outline, which belongs to the subject; titles in Archivo, labels in Cascadia Mono; every image has alt text
