import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** The added repositories the tests share, each as its canonical path. */
export interface Fixture {
  /** The temporary folder that holds the repositories. */
  root: string;
  /** A Python library. */
  shared: string;
  /** Depends on `shared` as editable, and on `alib`, which needs `blib`. */
  svcLive: string;
  /** Depends on `shared` by path, which uv installs a copy of. */
  svcCopy: string;
  /** Depends on a published `shared`, which only has the name of the other. */
  svcIndex: string;
  /** A Rust library. */
  base: string;
  /** A Rust program that depends on `base` by path. */
  tool: string;
  remove(): Promise<void>;
}

type Files = Record<string, string>;

interface Package {
  name: string;
  version: string;
  requires: string[];
  inSitePackages: Files;
  directUrl?: object;
}

const PYTHON = "3.13";

const SHARED_CLIENT = `class Client:
    """Talks to the shared service."""

    def fetch(self, name: str) -> str:
        return name


def default_client() -> Client:
    return Client()
`;

const USES_CLIENT = `from shared.client import Client

client = Client()
print(client.fetch("report"))
`;

const ALIB: Package = {
  name: "alib",
  version: "1.2.0",
  requires: ["blib"],
  inSitePackages: {
    "alib/__init__.py":
      "from blib import Beta\n\n\nclass Alpha:\n    beta: Beta = Beta()\n",
  },
};

const BLIB: Package = {
  name: "blib",
  version: "0.3.1",
  requires: [],
  inSitePackages: { "blib/__init__.py": "class Beta:\n    size: int = 1\n" },
};

function under(folder: string, files: Files): Files {
  return Object.fromEntries(
    Object.entries(files).map(([path, text]) => [`${folder}/${path}`, text]),
  );
}

function installed(library: Package): Files {
  const info = `${library.name}-${library.version}.dist-info`;
  const files: Files = {
    ...library.inSitePackages,
    [`${info}/METADATA`]: [
      "Metadata-Version: 2.4",
      `Name: ${library.name}`,
      `Version: ${library.version}`,
      ...library.requires.map((name) => `Requires-Dist: ${name}`),
      "",
    ].join("\n"),
    [`${info}/INSTALLER`]: "uv",
  };
  if (library.directUrl !== undefined) {
    files[`${info}/direct_url.json`] = JSON.stringify(library.directUrl);
  }
  const record = `${info}/RECORD`;
  files[record] = [...Object.keys(files), record]
    .map((path) => `${path},,\n`)
    .join("");
  return files;
}

function environment(pythonHome: string, libraries: Package[]): Files {
  return under(".venv", {
    "pyvenv.cfg": `home = ${pythonHome}\nimplementation = CPython\nversion_info = ${PYTHON}.0\ninclude-system-site-packages = false\n`,
    ...under(
      `lib/python${PYTHON}/site-packages`,
      Object.assign({}, ...libraries.map(installed)),
    ),
  });
}

function pyproject(name: string, dependencies: string[], rest = ""): string {
  return `[project]
name = "${name}"
version = "1.0.0"
requires-python = ">=${PYTHON}"
dependencies = ${JSON.stringify(dependencies)}
${rest}`;
}

function locked(
  name: string,
  version: string,
  source: string,
  dependencies: string[],
): string {
  const names = dependencies.map((each) => `{ name = "${each}" }`).join(", ");
  return `
[[package]]
name = "${name}"
version = "${version}"
source = { ${source} }
dependencies = [${names}]
`;
}

function uvLock(packages: string[]): string {
  return `version = 1\nrevision = 3\nrequires-python = ">=${PYTHON}"\n${packages.join("")}`;
}

const REGISTRY = 'registry = "https://pypi.org/simple"';

const SHARED_MODULES: Files = {
  "shared/__init__.py": "",
  "shared/client.py": SHARED_CLIENT,
};

function svcCopyIn(root: string, pythonHome: string): Files {
  return under("svc-copy", {
    "pyproject.toml": pyproject(
      "svc-copy",
      ["shared"],
      '\n[tool.uv.sources]\nshared = { path = "../shared" }\n',
    ),
    "uv.lock": uvLock([
      locked("shared", "1.0.0", 'directory = "../shared"', []),
      locked("svc-copy", "1.0.0", 'virtual = "."', ["shared"]),
    ]),
    "main.py": USES_CLIENT,
    ...environment(pythonHome, [
      {
        name: "shared",
        version: "1.0.0",
        requires: [],
        inSitePackages: SHARED_MODULES,
        directUrl: {
          url: pathToFileURL(join(root, "shared")).href,
          dir_info: { editable: false },
        },
      },
    ]),
  });
}

function svcIndexIn(pythonHome: string): Files {
  return under("svc-index", {
    "pyproject.toml": pyproject("svc-index", ["shared"]),
    "uv.lock": uvLock([
      locked("shared", "1.0.0", REGISTRY, []),
      locked("svc-index", "1.0.0", 'virtual = "."', ["shared"]),
    ]),
    "main.py": USES_CLIENT,
    ...environment(pythonHome, [
      {
        name: "shared",
        version: "1.0.0",
        requires: [],
        inSitePackages: SHARED_MODULES,
      },
    ]),
  });
}

function pythonRepositories(root: string): Files {
  const pythonHome = join(root, "python", "bin");
  return {
    [`python/bin/python${PYTHON}`]: "",
    [`python/lib/python${PYTHON}/os.py`]: 'name: str = "posix"\n',
    ...under("shared", {
      "pyproject.toml": pyproject("shared", []),
      "uv.lock": uvLock([locked("shared", "1.0.0", 'editable = "."', [])]),
      ...under("src", SHARED_MODULES),
      "src/shared/report.py": USES_CLIENT,
    }),
    ...under("svc-live", {
      "pyproject.toml": pyproject(
        "svc-live",
        ["alib", "shared"],
        '\n[tool.uv.sources]\nshared = { path = "../shared", editable = true }\n',
      ),
      "uv.lock": uvLock([
        locked("alib", "1.2.0", REGISTRY, ["blib"]),
        locked("blib", "0.3.1", REGISTRY, []),
        locked("shared", "1.0.0", 'editable = "../shared"', []),
        locked("svc-live", "1.0.0", 'virtual = "."', ["alib", "shared"]),
      ]),
      "main.py": `from alib import Alpha\n${USES_CLIENT}print(Alpha().beta)\n`,
      ...environment(pythonHome, [
        ALIB,
        BLIB,
        {
          name: "shared",
          version: "1.0.0",
          requires: [],
          inSitePackages: { "_shared.pth": join(root, "shared", "src") },
          directUrl: {
            url: pathToFileURL(join(root, "shared")).href,
            dir_info: { editable: true },
          },
        },
      ]),
    }),
    ...svcCopyIn(root, pythonHome),
    ...svcIndexIn(pythonHome),
  };
}

const RUST_REPOSITORIES: Files = {
  ...under("base", {
    "Cargo.toml":
      '[package]\nname = "base"\nversion = "0.1.0"\nedition = "2024"\n',
    "Cargo.lock":
      'version = 4\n\n[[package]]\nname = "base"\nversion = "0.1.0"\n',
    "src/lib.rs":
      "pub struct Greeting(pub String);\n\npub fn greet(name: &str) -> Greeting {\n    Greeting(name.to_owned())\n}\n",
  }),
  ...under("tool", {
    "Cargo.toml":
      '[package]\nname = "tool"\nversion = "0.1.0"\nedition = "2024"\n\n[dependencies]\nbase = { path = "../base" }\n',
    "Cargo.lock":
      'version = 4\n\n[[package]]\nname = "base"\nversion = "0.1.0"\n\n[[package]]\nname = "tool"\nversion = "0.1.0"\ndependencies = [\n "base",\n]\n',
    "src/main.rs":
      'use base::greet;\n\nfn main() {\n    println!("{}", greet("tool").0);\n}\n',
  }),
};

async function writeFiles(root: string, files: Files): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, text);
  }
}

/** `folder` is the name of a folder to have around the repositories. */
export async function makeFixture(folder = ""): Promise<Fixture> {
  const made = await realpath(await mkdtemp(join(tmpdir(), "mental-app-")));
  const root = join(made, folder);
  await writeFiles(root, {
    ...pythonRepositories(root),
    ...RUST_REPOSITORIES,
  });
  return {
    root,
    shared: join(root, "shared"),
    svcLive: join(root, "svc-live"),
    svcCopy: join(root, "svc-copy"),
    svcIndex: join(root, "svc-index"),
    base: join(root, "base"),
    tool: join(root, "tool"),
    remove: () => rm(made, { recursive: true }),
  };
}
