# Task: step names

Name each step class the task lists. A step class is one kind of step the system takes, at one level of the model; its `children` are the steps of the level below that make it up, and the task shows the name each child already has, with what it is for when it is a class.

- `id`: the class's ID, exactly as listed. Name every listed class once, and no other.
- `text`: the step's name, verb first, in a few words, such as `Claim the report`. It must hold an ASCII letter. Name only what the step's children read, write or reach: a name that mentions a store, a field, a port or a glossary term none of them touches is turned down.
- `so_that`: one sentence beginning `So that` that says what the step is for, such as `So that no other worker generates the report.`

What each level's class is:

- an outcome, `…/level:outcome/class:…`: a state a stored record comes to rest in, such as a report being done, with the goals that bring it there;
- a goal, `…/level:goal/class:…`: what an actor, such as a client, an operator or a clock, wants when it calls a way into the system, with the activations that serve it;
- an activation, `…/level:activation/class:…`: one way a call into a service runs, with the moves it makes in order; one with no children changes nothing.

Name a goal or an outcome in the words of the people it serves: its name and its sentence never say the name of a system the project uses, such as its database, or of a library, such as `celery` or `sqlalchemy`; such an answer is turned down. An activation may say them.
