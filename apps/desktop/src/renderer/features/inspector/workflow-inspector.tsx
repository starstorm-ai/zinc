import React from "react";
import {
  Badge,
  Button,
  Card,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Text
} from "@fluentui/react-components";
import type { BadgeProps } from "@fluentui/react-components";
import type { EditableWorkflowGraph, WorkflowRecord, WorkflowValidationResult } from "@any-harness/workflow";
import { InspectorSection } from "./inspector-fields";

export function WorkflowInspector({
  workflow,
  graph,
  validation,
  onMeta,
  onValidate
}: {
  workflow: WorkflowRecord | undefined;
  graph: EditableWorkflowGraph | null;
  validation: WorkflowValidationResult | null;
  onMeta: (patch: { name?: string; description?: string }) => void;
  onValidate: () => void;
}) {
  return (
    <div className="inspectorBody selectionInspector">
      <InspectorSection title="General">
        <Field label="Workflow name">
          <Input value={graph?.name ?? ""} onChange={(event) => onMeta({ name: event.target.value })} />
        </Field>
        <Field label="Description">
          <Input value={workflow?.document.definition.description ?? ""} onChange={(event) => onMeta({ description: event.target.value })} />
        </Field>
        <Field label="Project file">
          <Input value={workflow?.filePath ?? "Saved after a project is selected"} readOnly />
        </Field>
      </InspectorSection>

      <InspectorSection title="Workflow checks" description="Drafts are always saved. Run performs the same checks and stops when the workflow is invalid.">
        <div className="workflowMetricList">
          <Card className="workflowMetric" appearance="filled-alternative" size="small">
            <Text size={200}>Nodes</Text>
            <Badge appearance="tint" color="informative" size="small">{graph?.nodes.length ?? 0}</Badge>
          </Card>
          <Card className="workflowMetric" appearance="filled-alternative" size="small">
            <Text size={200}>Edges</Text>
            <Badge appearance="tint" color="informative" size="small">{graph?.edges.length ?? 0}</Badge>
          </Card>
          <Card className="workflowMetric" appearance="filled-alternative" size="small">
            <Text size={200}>DSL version</Text>
            <Badge appearance="tint" color="subtle" size="small">{workflow?.document.schemaVersion ?? 1}</Badge>
          </Card>
          <Card className="workflowMetric" appearance="filled-alternative" size="small">
            <Text size={200}>Status</Text>
            <StatusBadge status={validation ? (validation.ok ? "pass" : "review") : "draft"} />
          </Card>
        </div>
        {validation?.errors[0] && <MessageBar intent="error" layout="multiline"><MessageBarBody>{validation.errors[0]}</MessageBarBody></MessageBar>}
        <Button onClick={onValidate}>Check workflow</Button>
      </InspectorSection>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const normalized = status.toLowerCase();
  let color: BadgeProps["color"] = "subtle";
  if (["succeeded", "pass", "validated", "valid", "ready"].includes(normalized)) color = "success";
  else if (["running", "starting", "inprogress"].includes(normalized)) color = "informative";
  else if (["failed", "canceled", "gated", "needs review"].includes(normalized)) color = "danger";
  else if (["review", "waiting", "awaiting", "draft"].includes(normalized)) color = "warning";
  return <Badge size="small" appearance="tint" color={color}>{status}</Badge>;
}
