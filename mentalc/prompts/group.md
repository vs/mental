# Task: a build unit's components

Group the modules of one build unit into components, the boxes a reader sees when the model zooms out, and name each box. The task shows the default split, one component for each module that holds a handler or a stored class (or for the modules whose names give one slug), and each call from a function of one of those modules to a function of another.

- `components`: the boxes. Merge modules that do one job together, such as a module and the module whose functions only it calls; keep apart modules that do different jobs. Put every module the task lists in exactly one box, and no module it does not list.
- `name`: the box's display name, in a few words, such as `Report routes`. It must hold an ASCII letter, and may say only what the box's modules read, write or reach.
- `modules`: the dotted names of the box's modules, exactly as the task lists them, such as `app.api`. Modules that share a component in the task stay in one box.

Name each box in the words of the project's domain, as the glossary says them.
