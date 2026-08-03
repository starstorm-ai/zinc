import React, { useMemo, useState } from "react";
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Badge,
  Button,
  Card,
  Checkbox,
  Field,
  InfoLabel,
  Input,
  MessageBar,
  MessageBarBody,
  Radio,
  RadioGroup,
  Select,
  SpinButton,
  Switch,
  Text,
  Textarea,
} from "@fluentui/react-components";
import {
  Add20Regular,
  Dismiss16Regular,
  FolderOpen20Regular
} from "@fluentui/react-icons";
import type { JsonSchema, JsonValue } from "@any-harness/core";
import type { BindingValue, FieldBinding, NodeKind } from "@any-harness/node-schema";
import { formatSchemaValueTypes, schemaTypesCompatible, schemaValueTypes, type SchemaValueType } from "@any-harness/node-schema";
import type { ExecutionSnapshot } from "@any-harness/execution-engine";
import { DEFAULT_WORKFLOW_TIMEOUT_MS, MAX_NODE_TIMEOUT_MS, MIN_NODE_TIMEOUT_MS, type EditableWorkflowGraph } from "@any-harness/workflow";
import { InspectorSection, InspectorTabs } from "./inspector-components";
import { committedIntegerValue } from "./inspector-values";

type AgentDetection = { profile: { id: string; name: string }; installed: boolean; modes: string[] };
const inspectorModeStorageKey = "any-harness.inspector-advanced";

export function NodeInspectorV03({
  node,
  graph,
  runGraph,
  agents,
  onPatch,
  onConfigPatch
}: {
  node: EditableWorkflowGraph["nodes"][number];
  graph: EditableWorkflowGraph | null;
  runGraph: ExecutionSnapshot | null;
  agents: AgentDetection[];
  onPatch: (patch: Partial<EditableWorkflowGraph["nodes"][number]>) => void;
  onConfigPatch: (patch: Record<string, unknown>) => void;
}) {
  const [advanced, setAdvanced] = useState(() => window.localStorage.getItem(inspectorModeStorageKey) === "true");
  React.useEffect(() => window.localStorage.setItem(inspectorModeStorageKey, String(advanced)), [advanced]);
  const timeoutInputId = React.useId();
  const attemptsInputId = React.useId();
  const updateIo = (patch: Partial<typeof node.io>) => onPatch({ io: { ...node.io, ...patch } });
  const dataSources = useMemo(() => buildDataSources(graph, node.id, runGraph), [graph, node.id, runGraph]);
  const effectiveTimeoutSec = (node.timeout?.durationMs ?? graph?.settings.defaultTimeoutMs ?? DEFAULT_WORKFLOW_TIMEOUT_MS) / 1000;

  return (
    <div className="inspectorBody v03Inspector">
      <InspectorTabs advanced={advanced} onAdvancedChange={setAdvanced} />

      {!advanced && (
        <>
          <InspectorSection title="General">
            <Field label="Name"><Input value={node.name} onChange={(event) => onPatch({ name: event.target.value })} /></Field>
            <div className="fieldRow">
              <div className="inspectorLabeledControl">
                <InfoLabel
                  htmlFor={timeoutInputId}
                  info={`Maximum run time for this node in seconds. The workflow default is ${(graph?.settings.defaultTimeoutMs ?? DEFAULT_WORKFLOW_TIMEOUT_MS) / 1000} seconds.`}
                  size="small"
                >
                  Timeout (seconds)
                </InfoLabel>
                <SpinButton
                  id={timeoutInputId}
                  min={MIN_NODE_TIMEOUT_MS / 1000}
                  max={MAX_NODE_TIMEOUT_MS / 1000}
                  step={5}
                  value={effectiveTimeoutSec}
                  onChange={(_event, data) => {
                    const timeoutSec = committedIntegerValue(data.value, data.displayValue, {
                      min: MIN_NODE_TIMEOUT_MS / 1000,
                      max: MAX_NODE_TIMEOUT_MS / 1000
                    });
                    if (timeoutSec !== undefined) onPatch({ timeout: { durationMs: timeoutSec * 1000 } });
                  }}
                />
              </div>
              <div className="inspectorLabeledControl">
                <InfoLabel
                  htmlFor={attemptsInputId}
                  info="How many times this node may run before its failure path is used."
                  size="small"
                >
                  Attempts
                </InfoLabel>
                <SpinButton
                  id={attemptsInputId}
                  min={1}
                  max={20}
                  value={node.retry?.maxAttempts ?? 1}
                  onChange={(_event, data) => {
                    const maxAttempts = data.value ?? 1;
                    onPatch({ retry: maxAttempts > 1 ? { ...node.retry, maxAttempts } : undefined });
                  }}
                />
              </div>
            </div>
          </InspectorSection>

          {node.kind === "any-harness:agent" && <AgentEditor node={node} agents={agents} sources={dataSources} updateIo={updateIo} onConfigPatch={onConfigPatch} />}
          {node.kind === "any-harness:shell" && <ShellEditor node={node} onConfigPatch={onConfigPatch} />}
          {node.kind === "any-harness:if" && <IfEditor node={node} sources={dataSources} updateIo={updateIo} onConfigPatch={onConfigPatch} />}
          {node.kind === "any-harness:parallel" && <ParallelEditor node={node} graph={graph} onConfigPatch={onConfigPatch} />}
          {node.kind === "any-harness:join" && <JoinEditor node={node} graph={graph} onConfigPatch={onConfigPatch} />}
          {node.kind === "any-harness:loop" && <LoopEditor node={node} sources={dataSources} updateIo={updateIo} onConfigPatch={onConfigPatch} />}
          {node.kind === "any-harness:approval" && <ApprovalEditor node={node} onConfigPatch={onConfigPatch} />}

          {node.kind !== "any-harness:agent" && node.kind !== "any-harness:if" && node.kind !== "any-harness:loop" && (
            <InspectorSection title="Input parameters" description="Choose where this step receives each parameter.">
              <InputParameterEditor nodeType={node.kind} schema={node.io.inputSchema} bindings={node.io.bindings} sources={dataSources} onChange={(bindings) => updateIo({ bindings })} />
            </InspectorSection>
          )}
        </>
      )}

      {advanced && (
        <>
          <InspectorSection title="Input parameters schema" description="The resolved input parameters must match this schema before execution.">
            <JsonEditor value={node.io.inputSchema} onChange={(inputSchema) => updateIo({ inputSchema: inputSchema as JsonSchema })} />
          </InspectorSection>
          <InspectorSection title="Output parameters schema" description={node.kind === "any-harness:shell" ? "This schema is fixed by the Shell runtime and is read-only." : node.kind === "any-harness:if" || node.kind === "any-harness:loop" ? `${node.kind === "any-harness:if" ? "If" : "Loop"} only selects a control-flow path and has no output parameters.` : "Every execution writes output parameters using this schema."}>
            <JsonEditor
              value={node.io.outputSchema}
              readOnly={node.kind === "any-harness:shell" || node.kind === "any-harness:if" || node.kind === "any-harness:loop"}
              onChange={(outputSchema) => updateIo({ outputSchema: outputSchema as JsonSchema })}
            />
          </InspectorSection>
          <InspectorSection title="Shared data writes" description="Only explicit writes create a new shared data snapshot.">
            <JsonEditor value={node.io.stateWrites ?? []} onChange={(stateWrites) => updateIo({ stateWrites: Array.isArray(stateWrites) ? stateWrites as typeof node.io.stateWrites : [] })} />
          </InspectorSection>
          <InspectorSection title="Node configuration">
            <JsonEditor value={node.config} onChange={(config) => onPatch({ config: isRecord(config) ? config : {} })} />
          </InspectorSection>
        </>
      )}
    </div>
  );
}

function AgentEditor({ node, agents, sources, updateIo, onConfigPatch }: EditorProps & { agents: AgentDetection[]; sources: DataSourceOption[]; updateIo: (patch: Partial<EditableWorkflowGraph["nodes"][number]["io"]>) => void }) {
  const result = asRecord(node.config.result);
  const permissions = asRecord(node.config.permissions);
  const access = String(permissions.access);
  const resultSchema = node.io.outputSchema;
  const agentInputNames = ["systemPrompt", "prompt", "cwd", "skills", "mcp"];
  const agentInputSchema = schemaWithProperties(node.io.inputSchema, agentInputNames);
  const agentBindings = node.io.bindings.filter((binding) => {
    const name = topLevelBindingName(binding.target);
    return Boolean(name && agentInputNames.includes(name));
  });
  const otherBindings = node.io.bindings.filter((binding) => !agentBindings.includes(binding));
  return (
    <>
      <InspectorSection title="Agent">
        <Field label="Agent profile">
          <Select value={String(node.config.agentProfileId ?? "")} onChange={(event) => onConfigPatch({ agentProfileId: event.target.value })}>
            <option value="" disabled>Select an agent</option>
            {agents.map((agent) => <option key={agent.profile.id} value={agent.profile.id}>{agent.profile.name}{agent.installed ? "" : " (unavailable)"}</option>)}
          </Select>
        </Field>
      </InspectorSection>
      <InspectorSection title="Permissions" description="Choose what this agent is allowed to use while it works.">
        <RadioGroup
          className="permissionChoices"
          aria-label="Agent access"
          value={access}
          onChange={(_event, data) => onConfigPatch({ permissions: { access: data.value } })}
        >
          <Radio
            className="permissionChoice"
            value="project"
            label={<span className="permissionChoiceLabel"><strong>Project only</strong><small>Edit the working folder. No internet or outside files.</small></span>}
          />
          <Radio
            className="permissionChoice"
            value="full"
            label={<span className="permissionChoiceLabel"><strong>Full access</strong><small>Use the internet, install packages, and access this computer.</small></span>}
          />
        </RadioGroup>
        <MessageBar className="permissionNotice" intent={access === "full" ? "warning" : "info"} layout="multiline">
          <MessageBarBody>
            {access === "full" ? "Runs without a sandbox. Use only for agents and prompts you trust." : "Recommended when the task only changes files in the working folder."}
          </MessageBarBody>
        </MessageBar>
      </InspectorSection>
      <InspectorSection title="Input parameters" description="For each parameter, enter a value or choose data produced by an earlier step.">
        <InputParameterEditor
          nodeType="any-harness:agent"
          schema={agentInputSchema}
          bindings={agentBindings}
          sources={sources}
          aliases={{ systemPrompt: "System Prompt", prompt: "Prompt", cwd: "Working directory", skills: "Skills", mcp: "MCP" }}
          onChange={(bindings) => updateIo({ bindings: [...otherBindings, ...bindings] })}
          showHelp={false}
        />
      </InspectorSection>
      <InspectorSection title="Output parameters">
        <Field label="Response format">
          <Select value={String(result.mode ?? "structuredRequired")} onChange={(event) => {
            const mode = event.target.value;
            onConfigPatch({ result: { ...result, mode } });
            if (mode === "textOnly") updateIo({ outputSchema: { type: "string" } });
            else if (node.io.outputSchema.type === "string") updateIo({ outputSchema: { type: "object", properties: {}, required: [], additionalProperties: false } });
          }}>
            <option value="structuredRequired">Structured result required</option>
            <option value="structuredOptional">Structured when available</option>
            <option value="textOnly">Text response only</option>
          </Select>
        </Field>
        {result.mode !== "textOnly" && <SchemaFieldBuilder schema={resultSchema} onChange={(outputSchema) => updateIo({ outputSchema })} compact />}
        <Text className="parameterHint" size={200}>Pass continues on Success. Failure or partial work continues on Failure. Blocked work waits for action.</Text>
      </InspectorSection>
    </>
  );
}

function ShellEditor({ node, onConfigPatch }: EditorProps) {
  const shell = asRecord(node.config.shell);
  const success = asRecord(node.config.successPolicy);
  const permissions = asRecord(node.config.permissions);
  return (
    <>
      <InspectorSection title="Shell">
        <Field label="Shell">
          <Select value={String(shell.kind ?? "direct")} onChange={(event) => onConfigPatch({ shell: { ...shell, kind: event.target.value } })}>
            <option value="direct">Direct executable</option>
            <option value="bash">Bash</option>
            <option value="git-bash">Git Bash</option>
            <option value="cmd">Command Prompt (cmd)</option>
            <option value="powershell">PowerShell</option>
          </Select>
        </Field>
      </InspectorSection>
      <InspectorSection title="Success">
        <Field label="Successful exit codes">
          <Input value={Array.isArray(success.exitCodes) ? success.exitCodes.join(", ") : "0"} onChange={(event) => onConfigPatch({ successPolicy: { ...success, exitCodes: event.target.value.split(",").map(Number).filter(Number.isFinite) } })} />
        </Field>
        <Switch checked={Boolean(success.failOnStderr)} onChange={(_event, data) => onConfigPatch({ successPolicy: { ...success, failOnStderr: data.checked } })} label="Treat stderr as failure" />
      </InspectorSection>
      <InspectorSection title="Permissions">
        <Switch checked={Boolean(permissions.requiresApproval)} onChange={(_event, data) => onConfigPatch({ permissions: { ...permissions, requiresApproval: data.checked } })} label="Ask before running" />
      </InspectorSection>
    </>
  );
}

function IfEditor({ node, sources, updateIo, onConfigPatch }: EditorProps & {
  sources: DataSourceOption[];
  updateIo: (patch: Partial<EditableWorkflowGraph["nodes"][number]["io"]>) => void;
}) {
  return <ExpressionControlEditor node={node} sources={sources} updateIo={updateIo} onConfigPatch={onConfigPatch} />;
}

function ExpressionControlEditor({ node, sources, updateIo, onConfigPatch, settings }: EditorProps & {
  sources: DataSourceOption[];
  updateIo: (patch: Partial<EditableWorkflowGraph["nodes"][number]["io"]>) => void;
  settings?: React.ReactNode;
}) {
  const condition = asRecord(node.config.condition);
  const expression = asRecord(condition.expression);
  return (
    <>
      <InspectorSection title="Input parameters" description="Add the values used by this condition, then enter a value or bind each one to an earlier step output.">
        <SchemaFieldBuilder
          schema={node.io.inputSchema}
          onChange={(inputSchema) => updateIo({
            inputSchema,
            bindings: bindingsForSchema(node.io.bindings, inputSchema)
          })}
        />
        <InputParameterEditor
          nodeType="any-harness:if"
          schema={node.io.inputSchema}
          bindings={node.io.bindings}
          sources={sources}
          onChange={(bindings) => updateIo({ bindings })}
          showHelp={false}
        />
      </InspectorSection>
      {settings}
      <InspectorSection title="Condition" description="Write a boolean JavaScript expression. Input parameters are available on the input object.">
        <Field label="JavaScript expression">
          <Textarea
            className="mono"
            rows={4}
            placeholder="input.risk >= input.threshold"
            value={String(expression.source ?? "")}
            onChange={(event) => onConfigPatch({ condition: { mode: "expression", expression: { language: "javascript", source: event.target.value } } })}
          />
        </Field>
        <ExpressionHelp nodeType={node.kind} />
      </InspectorSection>
    </>
  );
}

function ParallelEditor({ node, graph, onConfigPatch }: EditorProps & { graph: EditableWorkflowGraph | null }) {
  const branches = Array.isArray(node.config.branches) ? node.config.branches.map(String) : ["branch-1", "branch-2"];
  const concurrencyInputId = React.useId();
  return (
    <InspectorSection title="Parallel branches">
      <Field label="Branch names">
        <Input value={branches.join(", ")} onChange={(event) => onConfigPatch({ branches: event.target.value.split(",").map((item) => item.trim()).filter(Boolean) })} />
      </Field>
      <Field label="Join at">
        <Select value={String(node.config.joinId ?? "")} onChange={(event) => onConfigPatch({ joinId: event.target.value })}>
          <option value="">Select a Join</option>
          {graph?.nodes.filter((item) => item.kind === "any-harness:join").map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select>
      </Field>
      <div className="fieldRow">
        <div className="inspectorLabeledControl">
          <InfoLabel
            htmlFor={concurrencyInputId}
            info="Maximum number of branches that can run at the same time."
            size="small"
          >
            At once
          </InfoLabel>
          <SpinButton
            id={concurrencyInputId}
            min={1}
            value={Number(node.config.maxConcurrency ?? 2)}
            onChange={(_event, data) => onConfigPatch({ maxConcurrency: data.value ?? 1 })}
          />
        </div>
        <Field label="On failure">
          <Select value={String(node.config.failPolicy ?? "waitAll")} onChange={(event) => onConfigPatch({ failPolicy: event.target.value })}>
            <option value="failFast">Stop early</option>
            <option value="waitAll">Wait for others</option>
            <option value="continueOnError">Continue</option>
          </Select>
        </Field>
      </div>
    </InspectorSection>
  );
}

function JoinEditor({ node, graph, onConfigPatch }: EditorProps & { graph: EditableWorkflowGraph | null }) {
  const mapping = asRecord(node.config.mapping);
  return (
    <InspectorSection title="Join">
      <Field label="Parallel step">
        <Select value={String(node.config.gatewayId ?? "")} onChange={(event) => onConfigPatch({ gatewayId: event.target.value })}>
          <option value="">Select Parallel</option>
          {graph?.nodes.filter((item) => item.kind === "any-harness:parallel").map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select>
      </Field>
      <Field label="Continue when">
        <Select value={String(node.config.waitFor ?? "all")} onChange={(event) => onConfigPatch({ waitFor: event.target.value })}>
          <option value="all">All branches finish</option>
          <option value="any">First successful branch</option>
        </Select>
      </Field>
      <Field label="Combined result">
        <Select value={String(mapping.mode ?? "objectByBranch")} onChange={(event) => onConfigPatch({ mapping: { mode: event.target.value } })}>
          <option value="objectByBranch">Object by branch</option>
          <option value="array">Array</option>
          <option value="select">First success</option>
        </Select>
      </Field>
    </InspectorSection>
  );
}

function LoopEditor({ node, sources, updateIo, onConfigPatch }: EditorProps & {
  sources: DataSourceOption[];
  updateIo: (patch: Partial<EditableWorkflowGraph["nodes"][number]["io"]>) => void;
}) {
  const repeatsInputId = React.useId();
  return <ExpressionControlEditor
    node={node}
    sources={sources}
    updateIo={updateIo}
    onConfigPatch={onConfigPatch}
    settings={(
      <InspectorSection title="Loop">
        <div className="inspectorLabeledControl">
          <InfoLabel
            htmlFor={repeatsInputId}
            info="Hard limit that prevents an accidental infinite loop."
          >
            Maximum repeats
          </InfoLabel>
          <SpinButton
            id={repeatsInputId}
            min={1}
            max={1000}
            value={Number(node.config.maxIterations ?? 10)}
            onChange={(_event, data) => onConfigPatch({ maxIterations: data.value ?? 1 })}
          />
        </div>
      </InspectorSection>
    )}
  />;
}

function ApprovalEditor({ node, onConfigPatch }: EditorProps) {
  return (
    <InspectorSection title="Approval">
      <Field label="Message"><Textarea value={String(node.config.message ?? "")} onChange={(event) => onConfigPatch({ message: event.target.value })} /></Field>
    </InspectorSection>
  );
}

type DataSourceOption = { label: string; value: string; types: SchemaValueType[] };
type ParameterMode = "unset" | "value" | "source" | "expression" | "legacyTemplate";

function InputParameterEditor({ nodeType, schema, bindings, sources, aliases = {}, showHelp = true, onChange }: {
  nodeType: NodeKind;
  schema: JsonSchema;
  bindings: FieldBinding[];
  sources: DataSourceOption[];
  aliases?: Record<string, string>;
  showHelp?: boolean;
  onChange: (bindings: FieldBinding[]) => void;
}) {
  const properties = asRecord(schema.properties);
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  const schemaNames = Object.keys(properties);
  const bindingNames = bindings.map((binding) => topLevelBindingName(binding.target)).filter((name): name is string => Boolean(name));
  const names = [...new Set([...schemaNames, ...bindingNames])];

  const update = (name: string, value?: BindingValue) => {
    const target = parameterTarget(name);
    const existing = bindings.findIndex((binding) => binding.target === target);
    if (!value) {
      if (existing >= 0) onChange(bindings.filter((_, index) => index !== existing));
      return;
    }
    const next: FieldBinding = { target, value, optional: !required.has(name) };
    onChange(existing >= 0 ? bindings.map((binding, index) => index === existing ? next : binding) : [...bindings, next]);
  };

  return (
    <div className="inputParameterEditor">
      {names.map((name) => {
        const target = parameterTarget(name);
        const binding = bindings.find((item) => item.target === target);
        return <InputParameterRow
          key={name}
          name={name}
          label={aliases[name] ?? name}
          definition={asRecord(properties[name])}
          required={required.has(name)}
          binding={binding}
          sources={sources}
          onChange={(value) => update(name, value)}
        />;
      })}
      {names.length === 0 && <Text className="parameterHint" size={200}>No input parameters are defined for this node.</Text>}
      {showHelp && <ExpressionHelp nodeType={nodeType} />}
    </div>
  );
}

function InputParameterRow({ name, label, definition, required, binding, sources, onChange }: {
  name: string;
  label: string;
  definition: Record<string, unknown>;
  required: boolean;
  binding?: FieldBinding;
  sources: DataSourceOption[];
  onChange: (value?: BindingValue) => void;
}) {
  const literalOnly = ["systemPrompt", "cwd", "skills", "mcp"].includes(name);
  const mode = parameterMode(binding?.value, required);
  const targetTypes = schemaValueTypes(definition);
  const compatibleSources = sources.filter((item) => schemaTypesCompatible(targetTypes, item.types));
  const selectMode = (next: ParameterMode) => {
    if (next === "unset") return onChange(undefined);
    if (next === "value") return onChange({ kind: "literal", value: defaultLiteralValue(definition) });
    if (next === "source" && compatibleSources[0]) return onChange({ kind: "path", source: compatibleSources[0].value });
    if (next === "expression") return onChange({ kind: "expression", language: "javascript", source: "source.output" });
  };
  const source = binding?.value.kind === "path" ? binding.value.source : "";
  const sourceOptions = source && !sources.some((item) => item.value === source)
    ? [{ label: `Current source · ${source} · Unknown`, value: source, types: ["unknown" as const] }, ...sources]
    : sources;
  const selectedSource = sourceOptions.find((item) => item.value === source);
  const sourceMismatch = mode === "source" && selectedSource && !schemaTypesCompatible(targetTypes, selectedSource.types);

  return (
    <Card className="inputParameterCard" appearance="filled-alternative" size="small">
      <div className="inputParameterHead">
        <Text weight="semibold">{label}</Text>
        <span className="inputParameterMeta">
          <Badge appearance="tint" color="informative" size="small">{formatSchemaValueTypes(targetTypes)}</Badge>
          {required && <Badge appearance="tint" color="important" size="small">Required</Badge>}
        </span>
      </div>
      <div className="inputParameterControls">
        {literalOnly ? (
          <LiteralParameterInput name={name} definition={definition} value={binding?.value.kind === "literal" ? binding.value.value : ""} onChange={(value) => onChange({ kind: "literal", value })} />
        ) : <>
          <Select aria-label={`${label} input mode`} value={mode} onChange={(event) => selectMode(event.target.value as ParameterMode)}>
            {!required && <option value="unset">Not set</option>}
            <option value="value">Enter a value</option>
            <option value="source" disabled={!compatibleSources.length && mode !== "source"}>Use earlier output</option>
            <option value="expression">Use an expression</option>
            {mode === "legacyTemplate" && <option value="legacyTemplate">Legacy text template</option>}
          </Select>
          {mode === "value" && <LiteralParameterInput name={name} definition={definition} value={binding?.value.kind === "literal" ? binding.value.value : defaultLiteralValue(definition)} onChange={(value) => onChange({ kind: "literal", value })} />}
          {mode === "source" && <Select className={sourceMismatch ? "invalid" : ""} aria-invalid={sourceMismatch ? "true" : undefined} aria-label={`${label} data source`} value={source} onChange={(event) => onChange({ kind: "path", source: event.target.value })}>{sourceOptions.map((item) => <option key={`${item.value}-${item.label}`} value={item.value} disabled={!schemaTypesCompatible(targetTypes, item.types)}>{item.label}</option>)}</Select>}
          {sourceMismatch && (
            <MessageBar className="parameterTypeError" intent="error" layout="multiline">
              <MessageBarBody>{label} expects {formatSchemaValueTypes(targetTypes)}, but the selected source is {formatSchemaValueTypes(selectedSource.types)}. Choose a compatible child parameter or use an expression that returns {formatSchemaValueTypes(targetTypes)}.</MessageBarBody>
            </MessageBar>
          )}
          {mode === "expression" && <Textarea className="mono parameterExpression" rows={2} aria-label={`${label} expression`} placeholder="source.output.task" value={binding?.value.kind === "expression" ? binding.value.source : ""} onChange={(event) => onChange({ kind: "expression", language: "javascript", source: event.target.value })} />}
          {mode === "legacyTemplate" && <Textarea className="mono parameterExpression" rows={2} aria-label={`${label} legacy template`} value={binding?.value.kind === "template" ? binding.value.source : ""} onChange={(event) => onChange({ kind: "template", source: event.target.value })} />}
        </>}
      </div>
    </Card>
  );
}

function LiteralParameterInput({ name, definition, value, onChange }: { name: string; definition: Record<string, unknown>; value: JsonValue; onChange: (value: JsonValue) => void }) {
  const type = String(definition.type ?? "string");
  if (name === "cwd" && type === "string") {
    const currentPath = typeof value === "string" ? value : "";
    return <span className="pathPicker">
      <Input aria-label="cwd" readOnly placeholder="Select a working directory" value={currentPath} />
      <Button
        type="button"
        appearance="subtle"
        className="iconButton"
        title="Select working directory"
        aria-label="Select cwd"
        onClick={() => void selectDirectoryOnce(currentPath).then((path) => path && onChange(path))}
        icon={<FolderOpen20Regular />}
      />
    </span>;
  }
  if (name === "systemPrompt" && type === "string") {
    return <Textarea rows={6} placeholder="Define the agent role, constraints, and persistent instructions." value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} />;
  }
  if (name === "skills" && type === "array") {
    return <SkillDirectoriesInput value={Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []} onChange={onChange} />;
  }
  if (type === "boolean") return <Checkbox className="parameterBoolean" checked={Boolean(value)} onChange={(_event, data) => onChange(data.checked === true)} label="Enabled" />;
  if (type === "number" || type === "integer") return <Input type="number" step={type === "integer" ? 1 : "any"} value={typeof value === "number" ? String(value) : ""} onChange={(event) => onChange(Number(event.target.value))} />;
  if (type === "object" || type === "array") return <JsonLiteralInput value={value} expectedType={type} onChange={onChange} />;
  if (name === "task" || name === "prompt") return <Textarea rows={4} value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} />;
  return <Input value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} />;
}

function SkillDirectoriesInput({ value, onChange }: { value: string[]; onChange: (value: JsonValue) => void }) {
  const update = (index: number, path: string) => onChange(value.map((item, itemIndex) => itemIndex === index ? path : item));
  return <div className="skillDirectories">
    {value.map((path, index) => <div className="pathPicker" key={`${path}-${index}`}>
      <Input aria-label={`Skill folder ${index + 1}`} readOnly placeholder="Select a skill folder" value={path} />
      <Button appearance="subtle" type="button" className="iconButton" title="Select skill folder" aria-label={`Select skill folder ${index + 1}`} icon={<FolderOpen20Regular />} onClick={() => void selectDirectoryOnce(path).then((selected) => selected && update(index, selected))} />
      <Button appearance="subtle" type="button" className="iconTextButton" title="Remove skill folder" aria-label={`Remove skill folder ${index + 1}`} icon={<Dismiss16Regular />} onClick={() => onChange(value.filter((_, itemIndex) => itemIndex !== index))} />
    </div>)}
    <Button appearance="subtle" type="button" className="secondaryAction" icon={<Add20Regular />} onClick={() => void selectDirectoryOnce("").then((selected) => selected && onChange([...value, selected]))}>Add skill folder</Button>
    <Text className="parameterHint" size={200}>Each folder must contain a SKILL.md file.</Text>
  </div>;
}

function JsonLiteralInput({ value, expectedType, onChange }: { value: JsonValue; expectedType: "object" | "array"; onChange: (value: JsonValue) => void }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [invalid, setInvalid] = useState(false);
  React.useEffect(() => setText(JSON.stringify(value, null, 2)), [value]);
  return <div className={`parameterJson ${invalid ? "invalid" : ""}`}><Textarea className="mono" rows={4} value={text} onChange={(event) => {
    setText(event.target.value);
    try {
      const next = JSON.parse(event.target.value);
      if (expectedType === "array" ? !Array.isArray(next) : !isRecord(next)) throw new Error(`Expected ${expectedType}`);
      setInvalid(false);
      onChange(next as JsonValue);
    } catch { setInvalid(true); }
  }} />{invalid && <MessageBar intent="error" layout="multiline"><MessageBarBody>Enter a valid JSON {expectedType}.</MessageBarBody></MessageBar>}</div>;
}

function ExpressionHelp({ nodeType }: { nodeType: NodeKind }) {
  const content = nodeType === "any-harness:if" || nodeType === "any-harness:loop"
    ? (
        <>
          <p><code>input</code> is the resolved object described by this {nodeType === "any-harness:if" ? "If" : "Loop"} node&apos;s Input Schema.</p>
          <p>Use a schema field as <code>input.enabled</code> or <code>input[&quot;field-name&quot;]</code>.</p>
          <p>The expression must return a boolean value, for example <code>input.enabled === true</code>.</p>
        </>
      )
    : (
        <>
          <p><code>source.output</code> is the output from the step connected directly before this one.</p>
          <p><code>steps["agent"].output.result</code> reads a specific completed upstream step.</p>
          <p><code>state.run</code> is shared run data. <code>runtime.workspaceRoot</code> is the current folder.</p>
          <p>Expressions are read-only JavaScript, for example <code>source.output.count + 1</code>, <code>coalesce(source.output.task, "Fallback")</code>, or <code>len(source.output.items)</code>.</p>
          {nodeType === "any-harness:agent" && <p>To include upstream values in the task, use an expression such as <code>{'`Review this task: ${source.output.task}`'}</code>.</p>}
        </>
      );
  return (
    <Accordion className="expressionHelp" collapsible>
      <AccordionItem value="expression-help">
        <AccordionHeader size="small">Data source and expression help</AccordionHeader>
        <AccordionPanel><div>{content}</div></AccordionPanel>
      </AccordionItem>
    </Accordion>
  );
}

function SchemaFieldBuilder({ schema, onChange, compact = false, fixedTextParameters = [] }: { schema: JsonSchema; onChange: (schema: JsonSchema) => void; compact?: boolean; fixedTextParameters?: string[] }) {
  const properties = asRecord(schema.properties);
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  const rows = Object.entries(properties);
  const rename = (oldName: string, name: string) => { const next = { ...properties }; const value = next[oldName]; delete next[oldName]; next[name] = value; const nextRequired = [...required].map((item) => item === oldName ? name : item); onChange({ ...schema, type: "object", properties: next, required: nextRequired }); };
  return (
    <div className={`schemaBuilder ${compact ? "compact" : ""}`}>
      {rows.map(([name, definition]) => {
        const field = asRecord(definition);
        const fixedText = fixedTextParameters.includes(name);
        return (
          <div className={`schemaField ${fixedText ? "fixedText" : ""}`} key={name}>
            <Input aria-label="Parameter name" value={name} onChange={(event) => rename(name, event.target.value)} />
            {!fixedText && (
              <Select aria-label={`${name} type`} value={String(field.type ?? "string")} onChange={(event) => onChange({ ...schema, properties: { ...properties, [name]: { ...field, type: event.target.value } } })}>
                <option value="string">Text</option>
                <option value="number">Number</option>
                <option value="integer">Whole number</option>
                <option value="boolean">Yes / No</option>
                <option value="object">Object</option>
                <option value="array">List</option>
              </Select>
            )}
            <Checkbox
              className="fieldRequired"
              checked={required.has(name)}
              label="Required"
              onChange={(_event, data) => {
                const next = new Set(required);
                data.checked === true ? next.add(name) : next.delete(name);
                onChange({ ...schema, required: [...next] });
              }}
            />
            <Button
              appearance="subtle"
              type="button"
              className="iconTextButton"
              title="Remove parameter"
              aria-label={`Remove ${name}`}
              icon={<Dismiss16Regular />}
              onClick={() => {
                const next = { ...properties };
                delete next[name];
                onChange({ ...schema, properties: next, required: [...required].filter((item) => item !== name) });
              }}
            />
          </div>
        );
      })}
      <Button
        appearance="subtle"
        type="button"
        className="secondaryAction"
        icon={<Add20Regular />}
        onClick={() => {
          let index = 1;
          let name = `parameter${index}`;
          while (properties[name]) name = `parameter${++index}`;
          onChange({ ...schema, type: "object", properties: { ...properties, [name]: { type: "string" } }, required: [...required], additionalProperties: false });
        }}
      >
        Add parameter
      </Button>
    </div>
  );
}

function JsonEditor({ value, onChange, readOnly = false }: { value: unknown; onChange: (value: unknown) => void; readOnly?: boolean }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [invalid, setInvalid] = useState(false);
  React.useEffect(() => setText(JSON.stringify(value, null, 2)), [value]);
  return (
    <div className={`jsonEditor ${invalid ? "invalid" : ""} ${readOnly ? "readOnly" : ""}`}>
      <Textarea className="mono" value={text} readOnly={readOnly} aria-readonly={readOnly} onChange={(event) => { if (readOnly) return; const next = event.target.value; setText(next); try { onChange(JSON.parse(next)); setInvalid(false); } catch { setInvalid(true); } }} />
      {invalid && <MessageBar intent="error" layout="multiline"><MessageBarBody>Fix the JSON before continuing.</MessageBarBody></MessageBar>}
    </div>
  );
}

let directoryPickerRequest: Promise<string | undefined> | undefined;

async function selectDirectoryOnce(defaultPath: string) {
  if (directoryPickerRequest) return undefined;
  const request = window.anyHarness.selectDirectory(defaultPath) as Promise<string | undefined>;
  directoryPickerRequest = request;
  try {
    return await request;
  } catch (error) {
    console.error("Could not open the directory picker", error);
    return undefined;
  } finally {
    if (directoryPickerRequest === request) directoryPickerRequest = undefined;
  }
}

type EditorProps = { node: EditableWorkflowGraph["nodes"][number]; onConfigPatch: (patch: Record<string, unknown>) => void };
function buildDataSources(graph: EditableWorkflowGraph | null, nodeId: string, runGraph: ExecutionSnapshot | null): DataSourceOption[] {
  if (!graph) return [{ label: "Previous step · all output · Unknown", value: "source.output", types: ["unknown"] }];
  const incomingIds = new Set(graph.edges.filter((edge) => edge.to === nodeId).map((edge) => edge.from));
  const upstreamIds = collectUpstreamIds(graph, nodeId);
  const items: DataSourceOption[] = [];

  for (const upstream of graph.nodes.filter((node) => incomingIds.has(node.id))) {
    items.push(...schemaSourceOptions(upstream.io.outputSchema, "source.output", `Previous step · ${upstream.name}`));
    const preview = latestNodeOutput(runGraph?.run.workflowId === graph.id ? runGraph : null, upstream.id);
    if (preview !== undefined) items.push(...valueSourceOptions(preview, "source.output", `Previous step · ${upstream.name}`));
    const types = schemaValueTypes(upstream.io.outputSchema);
    items.push({ label: `Previous step · ${upstream.name} · all output · ${formatSchemaValueTypes(types)}`, value: "source.output", types });
  }
  for (const upstream of graph.nodes.filter((node) => upstreamIds.has(node.id))) {
    const base = `steps[${JSON.stringify(upstream.id)}].output`;
    items.push(...schemaSourceOptions(upstream.io.outputSchema, base, upstream.name));
    const preview = latestNodeOutput(runGraph?.run.workflowId === graph.id ? runGraph : null, upstream.id);
    if (preview !== undefined) items.push(...valueSourceOptions(preview, base, upstream.name));
    const types = schemaValueTypes(upstream.io.outputSchema);
    items.push({ label: `${upstream.name} · all output · ${formatSchemaValueTypes(types)}`, value: base, types });
  }
  items.push(
    { label: "Shared run data · Object", value: "state.run", types: ["object"] },
    { label: "Shared scope data · Object", value: "state.scope", types: ["object"] },
    { label: "Run runtime folder · Text", value: "runtime.workspaceRoot", types: ["string"] }
  );
  const unique = new Map<string, DataSourceOption>();
  for (const item of items) if (!unique.has(item.value)) unique.set(item.value, item);
  return [...unique.values()];
}

function latestNodeOutput(runGraph: ExecutionSnapshot | null, nodeId: string): JsonValue | undefined {
  if (!runGraph) return undefined;
  const execution = runGraph.attempts
    .filter((item) => item.workflowNodeId === nodeId && item.outputPacketId)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
  return execution?.outputPacketId ? runGraph.packets.find((packet) => packet.id === execution.outputPacketId)?.value : undefined;
}

function valueSourceOptions(value: JsonValue, base: string, label: string, depth = 0): DataSourceOption[] {
  if (depth > 2 || !isRecord(value)) return [];
  const options: DataSourceOption[] = [];
  for (const [name, child] of Object.entries(value)) {
    if (name === "runtime") continue;
    const childPath = appendExpressionPath(base, name);
    const childLabel = `${label} · ${name}`;
    const types = schemaValueTypes({ enum: [child] });
    options.push({ label: `${childLabel} · ${formatSchemaValueTypes(types)} · Last run`, value: childPath, types });
    options.push(...valueSourceOptions(child, childPath, childLabel, depth + 1));
  }
  return options;
}

function collectUpstreamIds(graph: EditableWorkflowGraph, nodeId: string) {
  const result = new Set<string>();
  const queue = graph.edges.filter((edge) => edge.to === nodeId).map((edge) => edge.from);
  while (queue.length) {
    const current = queue.shift()!;
    if (result.has(current)) continue;
    result.add(current);
    queue.push(...graph.edges.filter((edge) => edge.to === current).map((edge) => edge.from));
  }
  return result;
}

function schemaSourceOptions(schema: JsonSchema, base: string, label: string, depth = 0): DataSourceOption[] {
  if (depth > 2) return [];
  const options: DataSourceOption[] = [];
  for (const [name, definition] of Object.entries(asRecord(schema.properties))) {
    const value = appendExpressionPath(base, name);
    const fieldLabel = `${label} · ${name}`;
    const types = schemaValueTypes(definition);
    options.push({ label: `${fieldLabel} · ${formatSchemaValueTypes(types)}`, value, types });
    options.push(...schemaSourceOptions(asRecord(definition), value, fieldLabel, depth + 1));
  }
  return options;
}

function appendExpressionPath(base: string, name: string) {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? `${base}.${name}` : `${base}[${JSON.stringify(name)}]`;
}

function parameterMode(value: BindingValue | undefined, required: boolean): ParameterMode {
  if (!value) return required ? "value" : "unset";
  if (value.kind === "literal") return "value";
  if (value.kind === "path") return "source";
  if (value.kind === "expression") return "expression";
  if (value.kind === "template") return "legacyTemplate";
  return "unset";
}

function defaultLiteralValue(definition: Record<string, unknown>): JsonValue {
  if (isJsonValue(definition.default)) return structuredClone(definition.default);
  const type = String(definition.type ?? "string");
  if (type === "boolean") return false;
  if (type === "number" || type === "integer") return 0;
  if (type === "array") return [];
  if (type === "object") return {};
  return "";
}

function parameterTarget(name: string) { return `/${name.replace(/~/g, "~0").replace(/\//g, "~1")}`; }
function topLevelBindingName(target: string) {
  if (!target.startsWith("/") || target.slice(1).includes("/")) return undefined;
  return target.slice(1).replace(/~1/g, "/").replace(/~0/g, "~");
}
function bindingsForSchema(bindings: FieldBinding[], schema: JsonSchema) {
  const names = new Set(Object.keys(asRecord(schema.properties)));
  return bindings.filter((binding) => {
    const name = topLevelBindingName(binding.target);
    return name === undefined || names.has(name);
  });
}
function schemaWithProperties(schema: JsonSchema, included: string[]): JsonSchema {
  const next = structuredClone(schema);
  const properties = asRecord(next.properties);
  next.properties = Object.fromEntries(Object.entries(properties).filter(([name]) => included.includes(name)));
  if (Array.isArray(next.required)) next.required = next.required.map(String).filter((name) => included.includes(name));
  return next;
}
function asRecord(value: unknown): Record<string, unknown> { return isRecord(value) ? value : {}; }
function isRecord(value: unknown): value is Record<string, unknown> { return Boolean(value && typeof value === "object" && !Array.isArray(value)); }
function isJsonValue(value: unknown): value is JsonValue { return value === null || ["string", "number", "boolean"].includes(typeof value) || Array.isArray(value) && value.every(isJsonValue) || isRecord(value) && Object.values(value).every(isJsonValue); }
