import type { Key } from "../state/store.js";

type Props = {
  /** What the core said is wrong with the latest files, with the fix. */
  error: string | null;
  /** Why the source does not answer, while it does not. */
  offline: string | null;
  /** A focused element the latest model no longer has. */
  gone: Key | null;
};

/** What the viewer must tell, above the model it keeps showing. */
export function Notice({ error, offline, gone }: Props) {
  if (error === null && offline === null && gone === null) return null;
  return (
    <div role="alert" className="notice">
      {offline !== null && (
        <p className="notice-offline">
          Not connected: {offline}. Trying again every second.
        </p>
      )}
      {error !== null && <p className="notice-error">{error}</p>}
      {gone !== null && (
        <p className="notice-gone">
          <code>{gone}</code> is no longer in the model; showing what held it.
        </p>
      )}
    </div>
  );
}
