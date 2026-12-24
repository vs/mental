/** What went wrong or is missing, and what the user can do about it. */
export function Problem(props: {
  message: string;
  /** What to run in a terminal. */
  command?: string | null;
  button?: { label: string; onClick: () => void } | undefined;
}) {
  const { message, command, button } = props;
  return (
    <div role="alert" className="unlisted">
      <p>{message}</p>
      {command && <code>{command}</code>}
      {button && (
        <button type="button" onClick={button.onClick}>
          {button.label}
        </button>
      )}
    </div>
  );
}
