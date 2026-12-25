import { TriangleExclamationPoint } from "lucide-react";
import type { ComponentProps } from "react";

/** What went wrong or is missing, and what the user can do about it. */
export function Problem(props: {
  message: string;
  /** What to run in a terminal. */
  command?: string | null;
  /** Beside the alert, which a screen reader says in one go. */
  said?: { by: string; text: string } | null;
  buttons?: { label: string; onClick: () => void }[];
}) {
  const { message, command, said, buttons = [] } = props;
  return (
    <>
      <div role="alert" className="unlisted">
        <TriangleExclamationPoint size={15} className="warning" />
        <p>{message}</p>
        {command && <code>{command}</code>}
        {buttons.length > 0 && (
          <div>
            {buttons.map(({ label, onClick }) => (
              <button key={label} type="button" onClick={onClick}>
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      {said && (
        <figure className="last-words">
          <figcaption>{said.by}'s message</figcaption>
          <pre>{said.text}</pre>
        </figure>
      )}
    </>
  );
}

/** What went wrong in one repository. */
export function RepositoryProblem({
  name,
  ...problem
}: { name: string | undefined } & ComponentProps<typeof Problem>) {
  return (
    <article aria-label={name}>
      <h3>{name}</h3>
      <Problem {...problem} />
    </article>
  );
}
