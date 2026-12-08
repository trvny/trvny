import "./main.css";
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Badge } from "@openai/apps-sdk-ui/components/Badge";
import { Button } from "@openai/apps-sdk-ui/components/Button";

const roots = new WeakMap();
/** Reuse one React root per controller-owned mount. */
function render(node, view) {
  let root = roots.get(node);
  if (!root) {
    root = createRoot(node);
    roots.set(node, root);
  }
  flushSync(() => root.render(view));
}

/** Map task state to semantic badge color. */
function taskColor(status) {
  if (status === "completed") return "success";
  if (status === "failed") return "danger";
  if (["queued", "leased", "running"].includes(status)) return "info";
  return "secondary";
}

// Presentation only. Existing cockpit owns RPCs, selection and write guards.
window.petUI = {
  status(node, label, color) {
    render(node, <Badge size="lg" color={color}>{label}</Badge>);
  },
  targets(node, targets, selected, disabled, onSelect) {
    render(node, targets === null ? <span className="muted">No targets loaded.</span>
      : !targets.length ? <span className="muted">No configured targets.</span>
      : targets.map(target => (
        <Button key={target} className="target" variant="outline" size="2xl"
          selected={target === selected} aria-pressed={target === selected}
          disabled={disabled} onClick={() => onSelect(target)}>{target}</Button>
      )));
  },
  tasks(node, tasks, selected, onSelect) {
    render(node, !tasks.length ? <span className="muted">No recent tasks.</span>
      : tasks.map(task => (
        <div className="task-row" key={task.taskId}>
          <Badge color={taskColor(task.status)} size="md">{task.status}</Badge>
          <button type="button" className="task" aria-pressed={task.taskId === selected}
            onClick={() => onSelect(task.taskId)}>
            <span className="task-id">{task.taskId}</span>
            {task.result?.summary && <span className="muted task-summary">{task.result.summary}</span>}
          </button>
        </div>
      )));
  },
  taskState(node, status, label) {
    render(node, <>{status && <Badge color={taskColor(status)} size="md">{status}</Badge>}<span>{label}</span></>);
  },
};
