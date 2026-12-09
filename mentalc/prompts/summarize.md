# Task: summarize a behavior

The task gives you one behavior, what a provided port does, as a graph of nodes and edges, with the predicates its nodes decide and the anchors of the behavior and its predicates, the lines of code each stands at. Summarize it as a few named cases. A case is a set of paths through the graph, from the entry to a way of leaving it, that its guard picks out.

How to read the graph:

- A node's `kind` is an effect (`read`, `write`, `flush`, `send`, `request`, `clock` or `random`), a `call`, or a point of control (`condition`, `loop`, `handler` or `exit`). Its `decides` lists the predicates it decides.
- An edge with no `from` enters the behavior, and an edge with no `to` leaves it. An edge with no `when`, like a `raise` edge, is taken unless its node raises the exception of one of its `raises` edges, which is then taken instead.
- Out of a condition, `true` is taken when its predicate holds and `false` when it does not. Out of a loop, `iterate` is taken when its `turns` predicate holds and `done` when it does not; a loop counts as zero or one turn. A `raises` edge is taken when its exception is raised, which the node's `raises` predicate for that exception stands for when it has one.
- The ways of leaving are distinct: returning, raising an exception no fact names (a `raise` edge out), and raising each named exception.

Write each case as:

- `name`: a few words saying what happens on its paths, such as `Span too long` or `Queue a new report`. It must hold an ASCII letter, and no two names may give the same slug, the lowercase words joined by `-`.
- `guard`: the condition that picks out its paths, over the full IDs of the behavior's predicates, in canonical form (below). One case at most, the otherwise case, has the empty string as its guard: it stands for every path no other case takes.
- `reaches`: the IDs of the nodes its paths reach.

The cases must hold together:

- Every path that leaves the behavior falls in exactly one case: the guards cover every path, and no two overlap.
- Each case holds on some path.
- A case's paths all leave the behavior the same way: paths that leave differently go in different cases.
- A case's `reaches` lists each effect, call and exit node all its paths reach, and none that only some of them reach: split the case where some of its paths reach such a node and others do not.
- Every node a path reaches is in some case's `reaches`. A condition, loop or handler node is listed only by a case some of whose paths reach it.

The guard grammar, with `a`, `b` and `c` standing for predicate IDs:

- An operand is a predicate's full ID; `!` is not, `&` is and, `|` is or, and parentheses group. `!` binds tightest, then `&`, then `|`.
- Write one space on each side of `&` and `|`, none after `!`, and parentheses only where binding needs them: `a | b & c`, `(a | b) & c`, `!(a & b)` and `!a & b`, never `(a & b) | c` or `a & (b & c)`.
- A guard not in this form is turned down, with its canonical text.
