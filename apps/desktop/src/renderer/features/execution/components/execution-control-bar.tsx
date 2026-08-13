import React from "react";
import { Spinner, Switch, Toolbar, ToolbarButton, ToolbarDivider, Tooltip } from "@fluentui/react-components";
import {
  ArrowClockwise20Regular,
  ArrowReset20Regular,
  ArrowStepOver20Regular,
  Pause20Regular,
  Play20Filled,
  Save20Regular,
  Stop20Filled,
} from "@fluentui/react-icons";
import type { ExecutionRun, ExecutionSnapshot, NodeExecutionActions } from "@zinc/execution-engine";
import type { EditableWorkflowGraph } from "@zinc/workflow";
import "./execution-control-bar.css";

type ControlAction = "pause" | "continue" | "step" | "restart" | "retry" | "";

export function ExecutionControlBar({
  selectedNode,
  selectedRun,
  snapshot,
  nodeActions,
  hasManualDraft,
  starting,
  stopping,
  controlAction,
  viewMode,
  saveState,
  canSave,
  onStart,
  onPause,
  onContinue,
  onStop,
  onRestart,
  onStep,
  onRetry,
  onViewModeChange,
  onSave,
}: {
  selectedNode?: EditableWorkflowGraph["nodes"][number];
  selectedRun?: ExecutionRun;
  snapshot: ExecutionSnapshot | null;
  nodeActions: NodeExecutionActions;
  hasManualDraft: boolean;
  starting: boolean;
  stopping: boolean;
  controlAction: ControlAction;
  viewMode: "canvas" | "cards";
  saveState: "idle" | "saving" | "saved" | "error";
  canSave: boolean;
  onStart: () => Promise<void>;
  onPause: () => Promise<void>;
  onContinue: () => Promise<void>;
  onStop: () => Promise<void>;
  onRestart: () => Promise<void>;
  onStep: () => Promise<void>;
  onRetry: () => Promise<void>;
  onViewModeChange: (viewMode: "canvas" | "cards") => void;
  onSave: () => void;
}) {
  const run = snapshot?.run ?? selectedRun;
  const controlMode = run?.control?.mode ?? "continuous";
  const terminal = !run || ["succeeded", "failed", "canceled"].includes(run.status);
  const active = Boolean(run && !terminal);
  const busy = Boolean(starting || stopping || controlAction);
  const startReason = hasManualDraft
    ? "Send or clear the input below before starting from node configuration"
    : nodeActions.start.reason;
  const canStart = !active && !busy && !hasManualDraft && nodeActions.start.enabled;
  const canContinue = active && controlMode === "paused" && !busy;
  const canPause = active && controlMode === "continuous" && run?.status !== "canceling" && !busy;
  const canStop = active && run?.status !== "canceling" && !stopping && !controlAction;
  const canRestart = Boolean(run && run.status !== "canceling" && !busy);
  const canStep = active && controlMode === "paused" && !busy;
  const canRetry = Boolean(run && selectedNode && nodeActions.retry.enabled && !busy && run.status !== "canceling");
  const primaryIsContinue = controlMode === "paused" && active;

  return (
    <div className="executionControlBar">
      <Toolbar aria-label="Workflow execution controls" size="small">
        <ControlButton
          label={primaryIsContinue ? "Continue workflow (F5)" : startReason ?? `Start from ${selectedNode?.name ?? "selected node"}`}
          disabled={primaryIsContinue ? !canContinue : !canStart}
          className="executionStartButton"
          icon={starting || controlAction === "continue" ? <Spinner size="tiny" /> : <Play20Filled />}
          onClick={primaryIsContinue ? onContinue : onStart}
        />
        <ControlButton
          label={controlMode === "pause_requested" ? "Pausing after active nodes finish" : "Pause after active nodes finish"}
          disabled={!canPause}
          icon={controlMode === "pause_requested" || controlAction === "pause" ? <Spinner size="tiny" /> : <Pause20Regular />}
          onClick={onPause}
        />
        <ControlButton
          label={stopping ? "Stopping workflow" : "Stop workflow (Shift+F5)"}
          disabled={!canStop}
          className="executionStopButton"
          icon={stopping ? <Spinner size="tiny" /> : <Stop20Filled />}
          onClick={onStop}
        />
        <ControlButton
          label={canRestart ? "Stop and restart from the original entry" : "No run is available to restart"}
          disabled={!canRestart}
          icon={controlAction === "restart" ? <Spinner size="tiny" /> : <ArrowReset20Regular />}
          onClick={onRestart}
        />
        <ToolbarDivider />
        <ControlButton
          label={canStep ? "Run the next ready group, then pause (F10)" : "Pause the workflow before stepping"}
          disabled={!canStep}
          icon={controlAction === "step" || controlMode === "stepping" ? <Spinner size="tiny" /> : <ArrowStepOver20Regular />}
          onClick={onStep}
        />
        <ControlButton
          label={nodeActions.retry.reason ?? `Retry ${selectedNode?.name ?? "selected node"} from the current snapshot`}
          disabled={!canRetry}
          icon={controlAction === "retry" ? <Spinner size="tiny" /> : <ArrowClockwise20Regular />}
          onClick={onRetry}
        />
      </Toolbar>
      <Toolbar className="workflowControlToolbar" aria-label="Workflow view and file controls" size="small">
        <Tooltip content={viewMode === "canvas" ? "Switch to cards view" : "Switch to canvas view"} relationship="label">
          <Switch
            checked={viewMode === "cards"}
            aria-label={viewMode === "canvas" ? "Switch to cards view" : "Switch to canvas view"}
            onChange={(_event, data) => onViewModeChange(data.checked ? "cards" : "canvas")}
          />
        </Tooltip>
        <Tooltip content={saveState === "saving" ? "Saving workflow" : "Save workflow"} relationship="label">
          <ToolbarButton
            aria-label={saveState === "saving" ? "Saving workflow" : "Save workflow"}
            disabled={!canSave || saveState === "saving"}
            icon={saveState === "saving" ? <Spinner size="tiny" /> : <Save20Regular />}
            onClick={onSave}
          />
        </Tooltip>
      </Toolbar>
    </div>
  );
}

function ControlButton({ label, disabled, icon, onClick, className }: {
  label: string;
  disabled: boolean;
  icon: React.ReactElement;
  onClick: () => Promise<void>;
  className?: string;
}) {
  return (
    <Tooltip content={label} relationship="label">
      <span className="executionControlButtonWrap">
        <ToolbarButton
          aria-label={label}
          className={className}
          disabled={disabled}
          icon={icon}
          onClick={() => void onClick()}
        />
      </span>
    </Tooltip>
  );
}
