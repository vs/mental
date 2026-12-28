import { TriangleExclamationPoint } from "lucide-react";
import type { RefObject } from "react";
import type { Labels } from "./state/tabs.ts";

interface Button {
  label: string;
  onClick: () => void;
}

/** What went wrong or is missing, and what the user can do about it. */
export function Problem(props: {
  message: string;
  /** What to run in a terminal. */
  command?: string | null;
  /** Beside the alert, which a screen reader says in one go. */
  said?: { by: string; text: string } | null;
  buttons?: Button[];
  alertRef?: RefObject<HTMLDivElement | null>;
}) {
  const { message, command, said, buttons = [], alertRef } = props;
  return (
    <>
      <div ref={alertRef} role="alert" className="unlisted">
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

interface InRepository {
  repository: string;
  message: string;
  command: string | null;
}

/** What went wrong in each repository, said once however often it did. */
export function RepositoryProblems<One extends InRepository>(props: {
  problems: One[];
  labels: Labels;
  buttonsFor?: (problem: One) => Button[];
}) {
  const { problems, labels, buttonsFor = () => [] } = props;
  const each = new Map(
    problems.map((one) => [`${one.repository} ${one.message}`, one]),
  );
  return [...each].map(([key, problem]) => {
    const name = labels.get(problem.repository);
    return (
      <article key={key} aria-label={name}>
        <h3>{name}</h3>
        <Problem
          message={problem.message}
          command={problem.command}
          buttons={buttonsFor(problem)}
        />
      </article>
    );
  });
}
