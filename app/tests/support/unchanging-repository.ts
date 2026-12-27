import { type LinkedRepository, requireTrust } from "../../desktop/trust.ts";
import type { Repository } from "../../host/contract.ts";

/** A repository that no workspace has, as one that nothing changes. */
export function stayingLinked(repository: Repository): LinkedRepository {
  return {
    ...repository,
    whileTrusted: async (start) => {
      requireTrust(repository);
      return start();
    },
  };
}
