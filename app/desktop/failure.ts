import type { HostError } from "../host/contract.ts";

/** An error the page can show as it is: what failed and how to fix it. */
export class Failure extends Error {
  readonly category: HostError["category"];

  constructor({ category, message }: HostError) {
    super(message);
    this.category = category;
  }
}
