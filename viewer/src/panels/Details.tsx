import type { Node } from "../contract/snapshot.js";
import type { ViewState } from "../state/view.js";

type Props = {
  node: Node;
  trace: ViewState["trace"];
  onTrace: (trace: ViewState["trace"]) => void;
};

/** What the focused node is: its fields, its diagnostics, and tracing from it. */
export function Details({ node, trace, onTrace }: Props) {
  return (
    <section aria-label="Details" className="details">
      <h2>{node.label}</h2>
      <p className="details-kind">
        {node.kind}
        {node.derived && (
          <span className="details-derived">
            {" "}
            · derived: no record of the model stands for it
          </span>
        )}
      </p>
      {node.unresolved != null && (
        <p className="details-problem">unresolved: {node.unresolved}</p>
      )}
      {node.fields.length > 0 && (
        <dl className="details-fields">
          {node.fields.map((field) => (
            <div key={field.name}>
              <dt>{field.name}</dt>
              <dd>{field.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {node.diagnostics.length > 0 && (
        <ul aria-label="Diagnostics" className="details-diagnostics">
          {node.diagnostics.map((diagnostic) => (
            <li
              key={`${diagnostic.code} ${diagnostic.lines ?? ""} ${diagnostic.message}`}
              className={diagnostic.severity}
            >
              <code>{diagnostic.code}</code> {diagnostic.message}
            </li>
          ))}
        </ul>
      )}
      <fieldset className="details-trace">
        <legend>Trace</legend>
        <button
          type="button"
          aria-pressed={trace === "up"}
          onClick={() => onTrace(trace === "up" ? null : "up")}
        >
          What leads here
        </button>
        <button
          type="button"
          aria-pressed={trace === "down"}
          onClick={() => onTrace(trace === "down" ? null : "down")}
        >
          What this leads to
        </button>
      </fieldset>
    </section>
  );
}
