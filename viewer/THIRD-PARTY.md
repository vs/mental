# Third-party code in the viewer

The viewer ships these packages as their authors publish them, unmodified. Each keeps its own licence; this file names them and where their source is.

| Package | Version | Licence | Source | Shipped as |
|---|---|---|---|---|
| elkjs | 0.12.2 | EPL-2.0 OR GPL-3.0-or-later, used under EPL-2.0 | [github.com/kieler/elkjs](https://github.com/kieler/elkjs) | `elk-api.js` in the viewer's script and `elk-worker.min.js` as a file of its own, both unmodified |
| pixi.js | 8.23.0 | MIT | [github.com/pixijs/pixijs](https://github.com/pixijs/pixijs) | bundled into the viewer's script, unmodified |

## elkjs

elkjs is the Eclipse Layout Kernel compiled to JavaScript. The viewer uses it to lay out the boxes and wires of each container. It is distributed under the Eclipse Public License 2.0, whose full text is in the package's `LICENSE.md` and at [eclipse.org/legal/epl-2.0](https://www.eclipse.org/legal/epl-2.0/). Its source code is available from the repository above, at the tag of the version shipped.

Copyright (c) Kiel University and others.
