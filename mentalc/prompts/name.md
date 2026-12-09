# Task: display names

Give each record the task lists a display name: a few words that tell a reader what the record is or does. Each record is a JSON line, and the anchors give the line of code it stands at when it has one.

- `id`: the record's ID, exactly as listed. Name every listed record once, and no other.
- `text`: the name. It must hold an ASCII letter. Name only what the record reads, writes or reaches: a name that mentions a store, a field, a port or a glossary term the record does not touch is turned down.

What each kind of record is:

- an entity, such as `reports/api`: a service the project runs, or a system it uses;
- a port, `…/port:…`: a way into a service (provided), or a way out of it to a store, a queue, a setting or another service (required);
- a state variable, `…/var:…`: a stored field whose value the project's logic reads or writes;
- a predicate, `…/pred:…`: a condition the code decides, such as a branch, a filter, an exception raised, or a loop taking another turn;
- a move, `…/move:…`: steps that make one change to shared state.

Name a predicate by what holds when it is true, such as `Report not found`, and a move by the change it makes, such as `Mark the report done`.
