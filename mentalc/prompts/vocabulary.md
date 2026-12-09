# Task: the project's vocabulary

Find the words the project's people use for what it does: the things it stores, the states they pass through, the jobs it runs and the requests it serves. The task gives you the README when there is one; the entry points, and the stores with their state variables, each a record on a JSON line; the anchors of those records, the lines of code each stands at; and the files they stand in, whole.

Give each word as a term:

- `term`: the word or short phrase, as the project writes it in prose, such as `report` or `idempotency key`. It must hold an ASCII letter, and no two terms may give the same slug, the lowercase words joined by `-`.
- `sense`: one sentence saying what the word means in this project.
- `path`: the path of a file the task gives, exactly as given, that uses the word.
- `quote`: one or more whole lines copied exactly from that file, indentation included, that use the word. Never cut a line, and leave off the trailing newline (one is tolerated).

When the task gives kept terms, they are already part of the vocabulary: give only terms to add to them, none with the slug of a kept term.

Prefer the words a reader of the code meets often, and skip those every program shares, such as `function` or `error`.
