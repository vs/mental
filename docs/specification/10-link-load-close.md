# 10. Stage 5: link, load, close

**Status: Decided.**

## 10.1 Link

Link joins each required port to the provided port it reaches. Most links are exact key matches: a task name, a URL path against a route. A link that is a guess is marked `heuristic`. Link also binds pack predicates from call sites and configuration: `max_retries=3` fixes when "retries exhausted" is true; `task_acks_late = True` on Redis makes delivery at-least-once (F-S13).

## 10.2 Load and close

- **Load** runs each entity as one **instance**, which takes the entity's ID; no instance records are written. How many activations of a port run at once is a bound of the search, not a fact about a deployment. A configuration read is a binding that a run chooses (`WEBHOOK_URL` set or unset); the branch stays in the model (F-S6).
- **Close** makes the model runnable alone. Every provided port open to the outside gets a **driver** that can send any input class. Every required port leading outside gets a **stub** that answers with any declared outcome. Users, operators and the clock become **actors**.

Part of the [specification](../specification.md).
