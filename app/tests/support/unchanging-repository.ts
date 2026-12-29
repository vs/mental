import { type WorkspaceRepository, requireTrust } from "../../desktop/trust.ts";
import type { Repository } from "../../host/contract.ts";

/** A repository that no workspace has, as one that nothing changes. */
export function unchangingRepository(
  repository: Repository,
): WorkspaceRepository {
  return {
    ...repository,
    whileTrusted: async (start) => {
      requireTrust(repository);
      return start();
    },
  };
}
