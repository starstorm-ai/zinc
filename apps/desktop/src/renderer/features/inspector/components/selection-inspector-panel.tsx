import React from "react";
import {
  Avatar,
  Button,
  Field,
  Select,
  Toolbar,
  ToolbarButton,
  Tooltip
} from "@fluentui/react-components";
import {
  ArrowReset20Regular,
  BranchFork20Regular,
  Copy20Regular,
  Delete16Regular,
  FlashFlow20Regular,
  Save20Regular
} from "@fluentui/react-icons";
import type { ExecutionSnapshot } from "@any-harness/execution-engine";
import type { EditableWorkflowGraph, WorkflowRecord, WorkflowValidationResult } from "@any-harness/workflow";
import { InspectorPanel } from "../../../components/ui";
import type { AgentDetection } from "@any-harness/sdk/api";
import { workflowNodeAvatarProps, workflowNodeTypeLabel } from "../../workflow-editor/components/workflow-node-presentation";
import { InspectorSection } from "./inspector-fields";
import { NodeInspector } from "./node-inspector";
import { WorkflowInspector } from "./workflow-inspector";
import "./inspector.css";

type WorkflowNode = EditableWorkflowGraph["nodes"][number];
type WorkflowEdge = EditableWorkflowGraph["edges"][number];

export interface SelectionInspectorPanelProps {
  bodyRef?: React.Ref<HTMLDivElement>;
  className?: string;
  workflow?: WorkflowRecord;
  graph: EditableWorkflowGraph | null;
  selectedNode?: WorkflowNode;
  selectedEdge?: WorkflowEdge;
  runSnapshot: ExecutionSnapshot | null;
  agents: AgentDetection[];
  validation: WorkflowValidationResult | null;
  onNodePatch: (patch: Partial<WorkflowNode>) => void;
  onNodeConfigPatch: (patch: Record<string, unknown>) => void;
  onEdgeOutletChange: (outlet: string) => void;
  onDeleteEdge: () => void;
  onWorkflowMetaChange: (patch: { name?: string; description?: string }) => void;
  onValidateWorkflow: () => void;
  onReset: () => void;
  onApply: () => void | Promise<void>;
}

export function SelectionInspectorPanel({
  bodyRef,
  className,
  workflow,
  graph,
  selectedNode,
  selectedEdge,
  runSnapshot,
  agents,
  validation,
  onNodePatch,
  onNodeConfigPatch,
  onEdgeOutletChange,
  onDeleteEdge,
  onWorkflowMetaChange,
  onValidateWorkflow,
  onReset,
  onApply
}: SelectionInspectorPanelProps) {
  const typeLabel = selectedNode
    ? `${workflowNodeTypeLabel(selectedNode.kind)} node`
    : selectedEdge
      ? "Connection"
      : "Workflow";
  const title = selectedNode
    ? selectedNode.name
    : selectedEdge
      ? `${graph?.nodes.find((node) => node.id === selectedEdge.from)?.name ?? "Source"} → ${graph?.nodes.find((node) => node.id === selectedEdge.to)?.name ?? "Target"}`
      : workflow?.document.definition.name ?? "Workflow";
  const objectId = selectedNode?.id ?? selectedEdge?.id ?? workflow?.id;
  const avatar = selectedNode
    ? <Avatar size={36} {...workflowNodeAvatarProps(selectedNode.kind)} />
    : selectedEdge
      ? <Avatar size={36} icon={<BranchFork20Regular />} color="blue" />
      : <Avatar size={36} icon={<FlashFlow20Regular />} color="blue" />;

  return (
    <InspectorPanel
      bodyRef={bodyRef}
      className={className}
      title={title}
      subtitle={typeLabel}
      avatar={avatar}
      ariaLabel={`${typeLabel} inspector`}
      headerAction={objectId ? (
        <Toolbar size="small" aria-label="Inspector actions">
          <Tooltip content="Copy object ID" relationship="label">
            <ToolbarButton
              aria-label="Copy object ID"
              icon={<Copy20Regular />}
              onClick={() => void navigator.clipboard.writeText(objectId)}
            />
          </Tooltip>
        </Toolbar>
      ) : undefined}
      footer={(
        <>
          <Tooltip content="Restore values from when this object was selected" relationship="description">
            <Button appearance="subtle" icon={<ArrowReset20Regular />} onClick={onReset}>Reset</Button>
          </Tooltip>
          <Button appearance="primary" icon={<Save20Regular />} onClick={() => void onApply()}>Apply</Button>
        </>
      )}
    >
      {selectedNode ? (
        <NodeInspector
          node={selectedNode}
          graph={graph}
          runSnapshot={runSnapshot}
          agents={agents}
          onPatch={onNodePatch}
          onConfigPatch={onNodeConfigPatch}
        />
      ) : selectedEdge ? (
        <div className="inspectorBody selectionInspector">
          <InspectorSection title="Connection">
            <Field label="Edge outlet">
              <Select value={selectedEdge.outlet ?? "default"} onChange={(event) => onEdgeOutletChange(event.target.value)}>
                <option value="default">default</option>
                <option value="success">success</option>
                <option value="failure">failure</option>
                <option value="true">true</option>
                <option value="false">false</option>
                <option value="body">body</option>
                <option value="done">done</option>
                <option value="approved">approved</option>
                <option value="rejected">rejected</option>
              </Select>
            </Field>
            <Button appearance="secondary" className="dangerButton" icon={<Delete16Regular />} type="button" onClick={onDeleteEdge}>
              Delete connection
            </Button>
          </InspectorSection>
        </div>
      ) : (
        <WorkflowInspector
          workflow={workflow}
          graph={graph}
          validation={validation}
          onMeta={onWorkflowMetaChange}
          onValidate={onValidateWorkflow}
        />
      )}
    </InspectorPanel>
  );
}
