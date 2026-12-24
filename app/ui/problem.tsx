import { TriangleExclamationPoint } from "lucide-react";

/** What went wrong or is missing, and what the user can do about it. */
export function Problem(props: {
  message: string;
  /** What to run in a terminal. */
  command?: string | null;
  /** Beside the alert, which a screen reader says in one go. */
  cargoMessage?: string | null;
  button?: { label: string; onClick: () => void } | undefined;
}) {
  const { message, command, cargoMessage, button } = props;
  return (
    <>
      <div role="alert" className="unlisted">
        <TriangleExclamationPoint size={15} className="warning" />
        <p>{message}</p>
        {command && <code>{command}</code>}
        {button && (
          <button type="button" onClick={button.onClick}>
            {button.label}
          </button>
        )}
      </div>
      {cargoMessage && (
        <figure className="cargo-message">
          <figcaption>Cargo's message</figcaption>
          <pre>{cargoMessage}</pre>
        </figure>
      )}
    </>
  );
}
