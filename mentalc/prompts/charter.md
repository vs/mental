# Task: a level's charter

Write the charter of the level the task shows: who reads the model at this level, and the one question it answers for them. The task shows the level's record and each of its classes, the kinds of step the level is made of, with the name each was given and what it is for when it is a step class.

- `readers`: who reads the level, in a few words, such as `Product and support staff`. It must hold an ASCII letter.
- `question`: the one question the level answers for its readers, in one sentence that ends with a question mark, such as `What does a client get done when it asks for a report?` It must hold an ASCII letter.

What each kind of level is:

- `outcome`: one step is a stored record's whole life, until it comes to rest in a state such as done or failed; read by managers;
- `goal`: one step is what an actor, such as a client, an operator or a clock, gets done when it calls a way into the system; read by product and support;
- `activation`: one step is one way a service handles one call or message, with the moves it makes in order; read by developers;
- `move`: one step is one change to shared state; read by developers working on a concurrency problem.

Ask the question in the words of the project's domain, as its classes' names say it.
