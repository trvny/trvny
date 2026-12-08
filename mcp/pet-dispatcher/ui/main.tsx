import "./main.css";
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Badge } from "@openai/apps-sdk-ui/components/Badge";
import { Button } from "@openai/apps-sdk-ui/components/Button";

const roots = new WeakMap<HTMLElement, ReturnType<typeof createRoot>>();
/** Reuse one React root per controller-owned mount. */
function render(node: HTMLElement, view: React.ReactNode) {
  let root = roots.get(node);
  if (!root) {
    root = createRoot(node);
    roots.set(node, root);
  }
  flushSync(() => root.render(view));
}

/** Map task state to semantic badge color. */
function taskColor(status: string) {
  if (status === "completed") return "success";
  if (status === "failed" || status === "recovery_required") return "danger";
  if (["queued", "leased", "running", "cancel_requested"].includes(status)) return "info";
  return "secondary";
}

// Presentation only. Existing cockpit owns RPCs, selection and write guards.
type BadgeColor = NonNullable<React.ComponentProps<typeof Badge>["color"]>;
type Task = { taskId: string; status: string; result?: { summary?: string } };
const petUI = {
  status(node: HTMLElement, label: string, color: BadgeColor) {
    render(node, <Badge size="lg" color={color}>{label}</Badge>);
  },
  targets(node: HTMLElement, targets: string[] | null, selected: string | null, disabled: boolean, onSelect: (target: string) => void) {
    render(node, targets === null ? <span className="muted">No targets loaded.</span>
      : !targets.length ? <span className="muted">No configured targets.</span>
      : targets.map(target => (
        <Button color="secondary" key={target} className="target" variant="outline" size="2xl"
          selected={target === selected} aria-pressed={target === selected}
          disabled={disabled} onClick={() => onSelect(target)}>{target}</Button>
      )));
  },
  tasks(node: HTMLElement, tasks: Task[], selected: string | null, onSelect: (taskId: string) => void) {
    render(node, !tasks.length ? <span className="muted">No recent tasks.</span>
      : tasks.map(task => (
        <div className="task-row" key={task.taskId}>
          <Badge color={taskColor(task.status)} size="md">{task.status}</Badge>
          <button type="button" className="task" aria-label={[task.status, task.taskId, task.result?.summary].filter(Boolean).join(" · ")} aria-pressed={task.taskId === selected}
            onClick={() => onSelect(task.taskId)}>
            <span className="task-id">{task.taskId}</span>
            {task.result?.summary && <span className="muted task-summary">{task.result.summary}</span>}
          </button>
        </div>
      )));
  },
  taskState(node: HTMLElement, status: string | null, label: string) {
    render(node, <>{status && <Badge color={taskColor(status)} size="md">{status}</Badge>}<span>{label}</span></>);
  },
};

Object.assign(window, { petUI });

