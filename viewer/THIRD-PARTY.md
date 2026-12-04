# Third-party code in the viewer

The viewer ships these packages as their authors publish them, unmodified. Each keeps its own licence; this file names them and where their source is.

| Package | Version | Licence | Source | Shipped as |
|---|---|---|---|---|
| elkjs | 0.12.2 | EPL-2.0 OR GPL-3.0-or-later, used under EPL-2.0 | [github.com/kieler/elkjs](https://github.com/kieler/elkjs) | `elk-api.js` in the viewer's script and `elk-worker.min.js` as a file of its own, both unmodified |
| pixi.js | 8.23.0 | MIT | [github.com/pixijs/pixijs](https://github.com/pixijs/pixijs) | bundled into the viewer's script, unmodified |
| react, react-dom | 19.3.1 | MIT | [github.com/facebook/react](https://github.com/facebook/react) | bundled into the viewer's script, unmodified |
| @lezer/common, @lezer/highlight, @lezer/python, @lezer/java | see `pnpm-lock.yaml` | MIT | [github.com/lezer-parser](https://github.com/lezer-parser) | bundled into the viewer's script, unmodified |
| Cascadia Mono (@fontsource/cascadia-mono) | 5.3.0 | OFL-1.1 | [github.com/microsoft/cascadia-code](https://github.com/microsoft/cascadia-code) | font files beside the viewer, unmodified |
| Fixel Display, Fixel Text | commit `514fd02` | OFL-1.1 | [github.com/MacPaw/Fixel](https://github.com/MacPaw/Fixel) | font files beside the viewer, unmodified; the licence is `src/app/fonts/Fixel-OFL.txt` |

## elkjs

elkjs is the Eclipse Layout Kernel compiled to JavaScript. The viewer uses it to lay out the boxes and wires of each container. It is distributed under the Eclipse Public License 2.0, whose full text is in the package's `LICENSE.md` and at [eclipse.org/legal/epl-2.0](https://www.eclipse.org/legal/epl-2.0/). Its source code is available from the repository above, at the tag of the version shipped.

Copyright (c) Kiel University and others.
