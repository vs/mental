// Import rules, run by `pnpm depcruise --config .dependency-cruiser.cjs .`.
// The excluded paths match the recipe's exclude_globs, except node_modules:
// the rules on packages see an import only when the package is in the graph.
/** @type {import("dependency-cruiser").IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment:
        "Circular imports make load order matter and hide layering mistakes.",
      from: {},
      to: { circular: true },
    },
    {
      name: "not-to-dev-dep",
      severity: "error",
      comment:
        "Shipped code can't import a devDependency; move it to dependencies.",
      from: {
        path: "^",
        pathNot:
          "(^tests/|^desktop/|^scripts/mac-package\\.ts$|\\.test\\.tsx?$)",
      },
      to: { dependencyTypes: ["npm-dev"] },
    },
    {
      name: "desktop-not-to-dev-dep",
      severity: "error",
      comment:
        "Electron is the program that runs the desktop part, so it alone may be a devDependency.",
      from: { path: "^desktop/" },
      to: {
        dependencyTypes: ["npm-dev"],
        pathNot: "(^|/)node_modules/electron/",
      },
    },
    {
      name: "no-non-package-json",
      severity: "error",
      comment: "Every imported package must be declared in package.json.",
      from: {},
      to: { dependencyTypes: ["npm-no-pkg", "npm-unknown"] },
    },
    {
      name: "host-imports-no-other-part",
      severity: "error",
      comment: "The contract is what the other parts share; it needs neither.",
      from: { path: "^host/" },
      to: { path: "^(?!host/)", dependencyTypes: ["local"] },
    },
    {
      name: "ui-imports-only-host",
      severity: "error",
      comment: "The interface reaches the desktop part through the contract.",
      from: { path: "^ui/" },
      to: { path: "^(?!(ui|host)/)", dependencyTypes: ["local"] },
    },
    {
      name: "desktop-imports-only-host",
      severity: "error",
      comment: "The desktop part answers the contract and knows no interface.",
      from: { path: "^desktop/" },
      to: { path: "^(?!(desktop|host)/)", dependencyTypes: ["local"] },
    },
    {
      name: "page-imports-no-node",
      severity: "error",
      comment: "The interface and its contract also run in a plain browser.",
      from: { path: "^(ui|host)/" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "page-imports-no-electron",
      severity: "error",
      comment: "The interface and its contract also run in a plain browser.",
      from: { path: "^(ui|host)/" },
      to: { path: "(^|/)electron(/|$)" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: {
      path: "^(\\.[^/]+|dist|build|coverage)/|\\.config\\.m?ts$",
    },
    // Without these, an import of a package that has no `main` is unresolved,
    // and no rule on packages sees it.
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "types"],
    },
    // dependency-cruiser reads TypeScript through the typescript package only
    // up to 6.x; swc reads every version, so no import goes unseen.
    // The "missing-tsc-transpiler" warning is expected: it only says the
    // typescript package is newer than dependency-cruiser supports.
    parser: "swc",
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
  },
};
