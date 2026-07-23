import React, { useMemo, useState } from "react";
import { IconFolderOpen } from "@douyinfe/semi-icons";
import type { BindingValue, FieldBinding, JsonSchema, RunGraphSnapshot, UiWorkflowGraph, WorkflowNodeType } from "../shared/types";
import { formatSchemaValueTypes, schemaTypesCompatible, schemaValueTypes, type SchemaValueType } from "../shared/schema-types";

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
  node: UiWorkflowGraph["nodes"][number];
  graph: UiWorkflowGraph | null;
  runGraph: RunGraphSnapshot | null;
  agents: AgentDetection[];
  onPatch: (patch: Partial<UiWorkflowGraph["nodes"][number]>) => void;
  onConfigPatch: (patch: Record<string, unknown>) => void;
}) {
  const [advanced, setAdvanced] = useState(() => window.localStorage.getItem(inspectorModeStorageKey) === "true");
  React.useEffect(() => window.localStorage.setItem(inspectorModeStorageKey, String(advanced)), [advanced]);
  const updateIo = (patch: Partial<typeof node.io>) => onPatch({ io: { ...node.io, ...patch } });
  const dataSources = useMemo(() => buildDataSources(graph, node.id, runGraph), [graph, node.id, runGraph]);

  return (
    <div className="inspectorBody v03Inspector">
      <div className="modeSwitch" role="tablist" aria-label="Inspector detail">
        <button className={!advanced ? "active" : ""} onClick={() => setAdvanced(false)}>Simple</button>
        <button className={advanced ? "active" : ""} onClick={() => setAdvanced(true)}>Advanced</button>
      </div>

      <InspectorSection title="General">
        <label>Name<input value={node.name} onChange={(event) => onPatch({ name: event.target.value })} /></label>
        <div className="fieldRow">
          <label>Timeout (seconds)<input type="number" min={1} value={node.timeoutSec ?? ""} onChange={(event) => onPatch({ timeoutSec: event.target.value ? Number(event.target.value) : undefined })} /></label>
          <label>Attempts<input type="number" min={1} max={20} value={node.retry?.maxAttempts ?? 1} onChange={(event) => onPatch({ retry: Number(event.target.value) > 1 ? { ...node.retry, maxAttempts: Number(event.target.value) } : undefined })} /></label>
        </div>
      </InspectorSection>

      {node.type === "start" && <StartEditor node={node} onConfigPatch={onConfigPatch} updateIo={updateIo} />}
      {node.type === "agent" && <AgentEditor node={node} agents={agents} sources={dataSources} updateIo={updateIo} onConfigPatch={onConfigPatch} />}
      {(node.type === "shell" || node.type === "verify") && <ShellEditor node={node} onConfigPatch={onConfigPatch} />}
      {node.type === "if" && <IfEditor node={node} sources={dataSources} updateIo={updateIo} onConfigPatch={onConfigPatch} />}
      {node.type === "parallel" && <ParallelEditor node={node} graph={graph} onConfigPatch={onConfigPatch} />}
      {node.type === "join" && <JoinEditor node={node} graph={graph} onConfigPatch={onConfigPatch} />}
      {node.type === "loop" && <LoopEditor node={node} onConfigPatch={onConfigPatch} />}
      {node.type === "approval" && <ApprovalEditor node={node} onConfigPatch={onConfigPatch} />}

      {node.type !== "start" && node.type !== "agent" && node.type !== "if" && (
        <InspectorSection title="Input parameters" description="Choose where this step receives each parameter.">
          <InputParameterEditor nodeType={node.type} schema={node.io.inputSchema} bindings={node.io.bindings} sources={dataSources} onChange={(bindings) => updateIo({ bindings })} />
        </InspectorSection>
      )}

      {advanced && (
        <>
          <InspectorSection title="Input parameters schema" description="The resolved input parameters must match this schema before execution.">
            <JsonEditor value={node.io.inputSchema} onChange={(inputSchema) => updateIo({ inputSchema: node.type === "start" ? withoutSchemaProperty(inputSchema as JsonSchema, "folder") : inputSchema as JsonSchema })} />
          </InspectorSection>
          <InspectorSection title="Output parameters schema" description={node.type === "shell" || node.type === "verify" ? "This schema is fixed by the Shell runtime and is read-only." : node.type === "if" ? "If only selects a control-flow path and has no output parameters." : "Every execution writes output parameters using this schema."}>
            <JsonEditor
              value={node.io.outputSchema}
              readOnly={node.type === "shell" || node.type === "verify" || node.type === "if"}
              onChange={(outputSchema) => updateIo({ outputSchema: node.type === "start" ? withoutSchemaProperty(outputSchema as JsonSchema, "folder") : outputSchema as JsonSchema })}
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

function StartEditor({ node, onConfigPatch, updateIo }: EditorProps & { updateIo: (patch: Partial<UiWorkflowGraph["nodes"][number]["io"]>) => void }) {
  const output = asRecord(node.config.output);
  return (
    <>
      <InspectorSection title="Trigger">
        <label>Starts from<select value={String(node.config.trigger ?? "manual")} onChange={(event) => onConfigPatch({ trigger: event.target.value })}>
          <option value="manual">Run button</option><option value="api">API</option><option value="schedule">Schedule</option><option value="webhook">Webhook</option>
        </select></label>
      </InspectorSection>
      <InspectorSection title="Input parameters" description="These parameters appear when a run starts.">
        <SchemaFieldBuilder schema={node.io.inputSchema} onChange={(inputSchema) => {
          const nextSchema = withoutSchemaProperty(inputSchema, "folder");
          updateIo({ inputSchema: nextSchema, outputSchema: output.mode === "mapping" ? node.io.outputSchema : nextSchema });
        }} fixedTextParameters={["task"]} />
      </InspectorSection>
      <InspectorSection title="Output parameters">
        <label>Pass to the next step<select value={String(output.mode ?? "passthrough")} onChange={(event) => onConfigPatch({ output: { ...output, mode: event.target.value } })}>
          <option value="passthrough">All input parameters</option><option value="mapping">Selected parameters</option>
        </select></label>
      </InspectorSection>
    </>
  );
}

function AgentEditor({ node, agents, sources, updateIo, onConfigPatch }: EditorProps & { agents: AgentDetection[]; sources: DataSourceOption[]; updateIo: (patch: Partial<UiWorkflowGraph["nodes"][number]["io"]>) => void }) {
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
        <label>Agent profile<select value={String(node.config.agentProfileId ?? "")} onChange={(event) => onConfigPatch({ agentProfileId: event.target.value })}>
          <option value="" disabled>Select an agent</option>
          {agents.map((agent) => <option key={agent.profile.id} value={agent.profile.id}>{agent.profile.name}{agent.installed ? "" : " (unavailable)"}</option>)}
        </select></label>
      </InspectorSection>
      <InspectorSection title="Permissions" description="Choose what this agent is allowed to use while it works.">
        <div className="permissionChoices" role="radiogroup" aria-label="Agent access">
          <button type="button" className={`permissionChoice ${access === "project" ? "active" : ""}`} aria-pressed={access === "project"} onClick={() => onConfigPatch({ permissions: { access: "project" } })}>
            <strong>Project only</strong>
            <span>Edit the working folder. No internet or outside files.</span>
          </button>
          <button type="button" className={`permissionChoice full ${access === "full" ? "active" : ""}`} aria-pressed={access === "full"} onClick={() => onConfigPatch({ permissions: { access: "full" } })}>
            <strong>Full access</strong>
            <span>Use the internet, install packages, and access this computer.</span>
          </button>
        </div>
        <p className={`permissionNotice ${access === "full" ? "danger" : ""}`}>{access === "full" ? "Runs without a sandbox. Use only for agents and prompts you trust." : "Recommended when the task only changes files in the working folder."}</p>
      </InspectorSection>
      <InspectorSection title="Input parameters" description="For each parameter, enter a value or choose data produced by an earlier step.">
        <InputParameterEditor
          nodeType="agent"
          schema={agentInputSchema}
          bindings={agentBindings}
          sources={sources}
          aliases={{ systemPrompt: "System Prompt", prompt: "Prompt", cwd: "Working directory", skills: "Skills", mcp: "MCP" }}
          onChange={(bindings) => updateIo({ bindings: [...otherBindings, ...bindings] })}
          showHelp={false}
        />
      </InspectorSection>
      <InspectorSection title="Output parameters">
        <label>Response format<select value={String(result.mode ?? "structuredRequired")} onChange={(event) => {
          const mode = event.target.value;
          onConfigPatch({ result: { ...result, mode } });
          if (mode === "textOnly") updateIo({ outputSchema: { type: "string" } });
          else if (node.io.outputSchema.type === "string") updateIo({ outputSchema: { type: "object", properties: {}, required: [], additionalProperties: false } });
        }}>
          <option value="structuredRequired">Structured result required</option><option value="structuredOptional">Structured when available</option><option value="textOnly">Text response only</option>
        </select></label>
        {result.mode !== "textOnly" && <SchemaFieldBuilder schema={resultSchema} onChange={(outputSchema) => updateIo({ outputSchema })} compact />}
        <p className="parameterHint">Pass continues on Success. Failure or partial work continues on Failure. Blocked work waits for action.</p>
      </InspectorSection>
      <PathSummary labels={["Success", "Failure"]} />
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
        <label>Shell<select value={String(shell.kind ?? "direct")} onChange={(event) => onConfigPatch({ shell: { ...shell, kind: event.target.value } })}>
          <option value="direct">Direct executable</option>
          <option value="bash">Bash</option>
          <option value="git-bash">Git Bash</option>
          <option value="cmd">Command Prompt (cmd)</option>
          <option value="powershell">PowerShell</option>
        </select></label>
      </InspectorSection>
      <InspectorSection title="Success">
        <label>Successful exit codes<input value={Array.isArray(success.exitCodes) ? success.exitCodes.join(", ") : "0"} onChange={(event) => onConfigPatch({ successPolicy: { ...success, exitCodes: event.target.value.split(",").map(Number).filter(Number.isFinite) } })} /></label>
        <label className="checkLine"><input type="checkbox" checked={Boolean(success.failOnStderr)} onChange={(event) => onConfigPatch({ successPolicy: { ...success, failOnStderr: event.target.checked } })} />Treat stderr as failure</label>
      </InspectorSection>
      <InspectorSection title="Permissions">
        <label className="checkLine"><input type="checkbox" checked={Boolean(permissions.requiresApproval)} onChange={(event) => onConfigPatch({ permissions: { ...permissions, requiresApproval: event.target.checked } })} />Ask before running</label>
      </InspectorSection>
      <PathSummary labels={["Success", "Failure"]} />
    </>
  );
}

function IfEditor({ node, sources, updateIo, onConfigPatch }: EditorProps & {
  sources: DataSourceOption[];
  updateIo: (patch: Partial<UiWorkflowGraph["nodes"][number]["io"]>) => void;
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
          nodeType="if"
          schema={node.io.inputSchema}
          bindings={node.io.bindings}
          sources={sources}
          onChange={(bindings) => updateIo({ bindings })}
          showHelp={false}
        />
      </InspectorSection>
      <InspectorSection title="Condition" description="Write a boolean JavaScript expression. Input parameters are available on the input object.">
        <label>JavaScript expression
          <textarea
            className="mono"
            rows={4}
            placeholder="input.risk >= input.threshold"
            value={String(expression.source ?? "")}
            onChange={(event) => onConfigPatch({ condition: { mode: "expression", expression: { language: "javascript", source: event.target.value } } })}
          />
        </label>
        <ExpressionHelp nodeType="if" />
        <PathSummary labels={["Yes", "No"]} />
      </InspectorSection>
    </>
  );
}

function ParallelEditor({ node, graph, onConfigPatch }: EditorProps & { graph: UiWorkflowGraph | null }) {
  const branches = Array.isArray(node.config.branches) ? node.config.branches.map(String) : ["branch-1", "branch-2"];
  return <InspectorSection title="Parallel branches"><label>Branch names<input value={branches.join(", ")} onChange={(event) => onConfigPatch({ branches: event.target.value.split(",").map((item) => item.trim()).filter(Boolean) })} /></label><label>Join at<select value={String(node.config.joinId ?? "")} onChange={(event) => onConfigPatch({ joinId: event.target.value })}><option value="">Select a Join</option>{graph?.nodes.filter((item) => item.type === "join").map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><div className="fieldRow"><label>At once<input type="number" min={1} value={Number(node.config.maxConcurrency ?? 2)} onChange={(event) => onConfigPatch({ maxConcurrency: Number(event.target.value) })} /></label><label>On failure<select value={String(node.config.failPolicy ?? "waitAll")} onChange={(event) => onConfigPatch({ failPolicy: event.target.value })}><option value="failFast">Stop early</option><option value="waitAll">Wait for others</option><option value="continueOnError">Continue</option></select></label></div><PathSummary labels={branches} /></InspectorSection>;
}

function JoinEditor({ node, graph, onConfigPatch }: EditorProps & { graph: UiWorkflowGraph | null }) {
  const mapping = asRecord(node.config.mapping);
  return <InspectorSection title="Join"><label>Parallel step<select value={String(node.config.gatewayId ?? "")} onChange={(event) => onConfigPatch({ gatewayId: event.target.value })}><option value="">Select Parallel</option>{graph?.nodes.filter((item) => item.type === "parallel").map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>Continue when<select value={String(node.config.waitFor ?? "all")} onChange={(event) => onConfigPatch({ waitFor: event.target.value })}><option value="all">All branches finish</option><option value="any">First successful branch</option></select></label><label>Combined result<select value={String(mapping.mode ?? "objectByBranch")} onChange={(event) => onConfigPatch({ mapping: { mode: event.target.value } })}><option value="objectByBranch">Object by branch</option><option value="array">Array</option><option value="select">First success</option></select></label></InspectorSection>;
}

function LoopEditor({ node, onConfigPatch }: EditorProps) {
  const mode = String(node.config.mode ?? "while");
  const condition = asRecord(node.config.condition);
  return <InspectorSection title="Loop"><label>Repeat<select value={mode} onChange={(event) => onConfigPatch({ mode: event.target.value })}><option value="while">While condition is true</option><option value="forEach">For each item</option></select></label>{mode === "forEach" ? <label>Items expression<input className="mono" value={String(asRecord(node.config.items).source ?? "input.items")} onChange={(event) => onConfigPatch({ items: { language: "javascript", source: event.target.value } })} /></label> : <label>Condition<input className="mono" value={String(condition.source ?? "false")} onChange={(event) => onConfigPatch({ condition: { language: "javascript", source: event.target.value } })} /></label>}<div className="fieldRow"><label>Maximum repeats<input type="number" min={1} max={1000} value={Number(node.config.maxIterations ?? 10)} onChange={(event) => onConfigPatch({ maxIterations: Number(event.target.value) })} /></label><label>At limit<select value={String(node.config.onLimit ?? "fail")} onChange={(event) => onConfigPatch({ onLimit: event.target.value })}><option value="fail">Failure</option><option value="done">Finish</option></select></label></div><PathSummary labels={["Repeat", "Done"]} /></InspectorSection>;
}

function ApprovalEditor({ node, onConfigPatch }: EditorProps) { return <InspectorSection title="Approval"><label>Message<textarea value={String(node.config.message ?? "")} onChange={(event) => onConfigPatch({ message: event.target.value })} /></label><PathSummary labels={["Approved", "Rejected"]} /></InspectorSection>; }

type DataSourceOption = { label: string; value: string; types: SchemaValueType[] };
type ParameterMode = "unset" | "value" | "source" | "expression" | "legacyTemplate";

function InputParameterEditor({ nodeType, schema, bindings, sources, aliases = {}, showHelp = true, onChange }: {
  nodeType: WorkflowNodeType;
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
      {names.length === 0 && <p className="parameterHint">No input parameters are defined for this node.</p>}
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
    <div className="inputParameterCard">
      <div className="inputParameterHead">
        <strong>{label}</strong>
        <span>{formatSchemaValueTypes(targetTypes)}{required ? " · Required" : ""}</span>
      </div>
      <div className="inputParameterControls">
        {literalOnly ? (
          <LiteralParameterInput name={name} definition={definition} value={binding?.value.kind === "literal" ? binding.value.value : ""} onChange={(value) => onChange({ kind: "literal", value })} />
        ) : <>
          <select aria-label={`${label} input mode`} value={mode} onChange={(event) => selectMode(event.target.value as ParameterMode)}>
            {!required && <option value="unset">Not set</option>}
            <option value="value">Enter a value</option>
            <option value="source" disabled={!compatibleSources.length && mode !== "source"}>Use earlier output</option>
            <option value="expression">Use an expression</option>
            {mode === "legacyTemplate" && <option value="legacyTemplate">Legacy text template</option>}
          </select>
          {mode === "value" && <LiteralParameterInput name={name} definition={definition} value={binding?.value.kind === "literal" ? binding.value.value : defaultLiteralValue(definition)} onChange={(value) => onChange({ kind: "literal", value })} />}
          {mode === "source" && <select className={sourceMismatch ? "invalid" : ""} aria-invalid={sourceMismatch ? "true" : undefined} aria-label={`${label} data source`} value={source} onChange={(event) => onChange({ kind: "path", source: event.target.value })}>{sourceOptions.map((item) => <option key={`${item.value}-${item.label}`} value={item.value} disabled={!schemaTypesCompatible(targetTypes, item.types)}>{item.label}</option>)}</select>}
          {sourceMismatch && <small className="parameterTypeError">{label} expects {formatSchemaValueTypes(targetTypes)}, but the selected source is {formatSchemaValueTypes(selectedSource.types)}. Choose a compatible child parameter or use an expression that returns {formatSchemaValueTypes(targetTypes)}.</small>}
          {mode === "expression" && <textarea className="mono parameterExpression" rows={2} aria-label={`${label} expression`} placeholder="source.output.task" value={binding?.value.kind === "expression" ? binding.value.source : ""} onChange={(event) => onChange({ kind: "expression", language: "javascript", source: event.target.value })} />}
          {mode === "legacyTemplate" && <textarea className="mono parameterExpression" rows={2} aria-label={`${label} legacy template`} value={binding?.value.kind === "template" ? binding.value.source : ""} onChange={(event) => onChange({ kind: "template", source: event.target.value })} />}
        </>}
      </div>
    </div>
  );
}

function LiteralParameterInput({ name, definition, value, onChange }: { name: string; definition: Record<string, unknown>; value: JsonValue; onChange: (value: JsonValue) => void }) {
  const type = String(definition.type ?? "string");
  if (name === "cwd" && type === "string") {
    const currentPath = typeof value === "string" ? value : "";
    return <span className="pathPicker">
      <input aria-label="cwd" readOnly placeholder="Select a working directory" value={currentPath} />
      <button
        type="button"
        className="iconButton"
        title="Select working directory"
        aria-label="Select cwd"
        onClick={() => void window.anyHarness.selectDirectory(currentPath).then((path) => path && onChange(path))}
      ><IconFolderOpen /></button>
    </span>;
  }
  if (name === "systemPrompt" && type === "string") {
    return <textarea rows={6} placeholder="Define the agent role, constraints, and persistent instructions." value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} />;
  }
  if (name === "skills" && type === "array") {
    return <SkillDirectoriesInput value={Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []} onChange={onChange} />;
  }
  if (type === "boolean") return <label className="checkLine parameterBoolean"><input type="checkbox" checked={Boolean(value)} onChange={(event) => onChange(event.target.checked)} />Enabled</label>;
  if (type === "number" || type === "integer") return <input type="number" step={type === "integer" ? 1 : "any"} value={typeof value === "number" ? value : ""} onChange={(event) => onChange(Number(event.target.value))} />;
  if (type === "object" || type === "array") return <JsonLiteralInput value={value} expectedType={type} onChange={onChange} />;
  if (name === "task" || name === "prompt") return <textarea rows={4} value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} />;
  return <input value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} />;
}

function SkillDirectoriesInput({ value, onChange }: { value: string[]; onChange: (value: JsonValue) => void }) {
  const update = (index: number, path: string) => onChange(value.map((item, itemIndex) => itemIndex === index ? path : item));
  return <div className="skillDirectories">
    {value.map((path, index) => <div className="pathPicker" key={`${path}-${index}`}>
      <input aria-label={`Skill folder ${index + 1}`} readOnly placeholder="Select a skill folder" value={path} />
      <button type="button" className="iconButton" title="Select skill folder" aria-label={`Select skill folder ${index + 1}`} onClick={() => void window.anyHarness.selectDirectory(path).then((selected) => selected && update(index, selected))}><IconFolderOpen /></button>
      <button type="button" className="iconTextButton" title="Remove skill folder" aria-label={`Remove skill folder ${index + 1}`} onClick={() => onChange(value.filter((_, itemIndex) => itemIndex !== index))}>×</button>
    </div>)}
    <button type="button" className="secondaryAction" onClick={() => void window.anyHarness.selectDirectory("").then((selected) => selected && onChange([...value, selected]))}>Add skill folder</button>
    <p className="parameterHint">Each folder must contain a SKILL.md file.</p>
  </div>;
}

function JsonLiteralInput({ value, expectedType, onChange }: { value: JsonValue; expectedType: "object" | "array"; onChange: (value: JsonValue) => void }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [invalid, setInvalid] = useState(false);
  React.useEffect(() => setText(JSON.stringify(value, null, 2)), [value]);
  return <div className={`parameterJson ${invalid ? "invalid" : ""}`}><textarea className="mono" rows={4} value={text} onChange={(event) => {
    setText(event.target.value);
    try {
      const next = JSON.parse(event.target.value);
      if (expectedType === "array" ? !Array.isArray(next) : !isRecord(next)) throw new Error(`Expected ${expectedType}`);
      setInvalid(false);
      onChange(next as JsonValue);
    } catch { setInvalid(true); }
  }} />{invalid && <small>Enter a valid JSON {expectedType}.</small>}</div>;
}

function ExpressionHelp({ nodeType }: { nodeType: WorkflowNodeType }) {
  if (nodeType === "if") {
    return (
      <details className="expressionHelp">
        <summary>Data source and expression help</summary>
        <div>
          <p><code>input</code> is the resolved object described by this If node&apos;s Input Schema.</p>
          <p>Use a schema field as <code>input.enabled</code> or <code>input[&quot;field-name&quot;]</code>.</p>
          <p>The expression must return a boolean value, for example <code>input.enabled === true</code>.</p>
        </div>
      </details>
    );
  }
  return (
    <details className="expressionHelp">
      <summary>Data source and expression help</summary>
      <div>
        <p><code>source.output</code> is the output from the step connected directly before this one.</p>
        <p><code>steps["start"].output.task</code> reads a specific completed upstream step.</p>
        <p><code>state.run</code> is shared run data. <code>runtime.workspaceRoot</code> is the current folder.</p>
        <p>Expressions are read-only JavaScript, for example <code>source.output.count + 1</code>, <code>coalesce(source.output.task, "Fallback")</code>, or <code>len(source.output.items)</code>.</p>
        {nodeType === "agent" && <p>To include upstream values in the task, use an expression such as <code>{'`Review this task: ${source.output.task}`'}</code>.</p>}
      </div>
    </details>
  );
}

function SchemaFieldBuilder({ schema, onChange, compact = false, fixedTextParameters = [] }: { schema: JsonSchema; onChange: (schema: JsonSchema) => void; compact?: boolean; fixedTextParameters?: string[] }) {
  const properties = asRecord(schema.properties);
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  const rows = Object.entries(properties);
  const rename = (oldName: string, name: string) => { const next = { ...properties }; const value = next[oldName]; delete next[oldName]; next[name] = value; const nextRequired = [...required].map((item) => item === oldName ? name : item); onChange({ ...schema, type: "object", properties: next, required: nextRequired }); };
  return <div className={`schemaBuilder ${compact ? "compact" : ""}`}>{rows.map(([name, definition]) => { const field = asRecord(definition); const fixedText = fixedTextParameters.includes(name); return <div className={`schemaField ${fixedText ? "fixedText" : ""}`} key={name}><input aria-label="Parameter name" value={name} onChange={(event) => rename(name, event.target.value)} />{!fixedText && <select aria-label={`${name} type`} value={String(field.type ?? "string")} onChange={(event) => onChange({ ...schema, properties: { ...properties, [name]: { ...field, type: event.target.value } } })}><option value="string">Text</option><option value="number">Number</option><option value="integer">Whole number</option><option value="boolean">Yes / No</option><option value="object">Object</option><option value="array">List</option></select>}<label className="fieldRequired"><input type="checkbox" checked={required.has(name)} onChange={(event) => { const next = new Set(required); event.target.checked ? next.add(name) : next.delete(name); onChange({ ...schema, required: [...next] }); }} />Required</label><button type="button" className="iconTextButton" title="Remove parameter" onClick={() => { const next = { ...properties }; delete next[name]; onChange({ ...schema, properties: next, required: [...required].filter((item) => item !== name) }); }}>×</button></div>; })}<button type="button" className="secondaryAction" onClick={() => { let index = 1; let name = `parameter${index}`; while (properties[name]) name = `parameter${++index}`; onChange({ ...schema, type: "object", properties: { ...properties, [name]: { type: "string" } }, required: [...required], additionalProperties: false }); }}>Add parameter</button></div>;
}

function JsonEditor({ value, onChange, readOnly = false }: { value: unknown; onChange: (value: unknown) => void; readOnly?: boolean }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [invalid, setInvalid] = useState(false);
  React.useEffect(() => setText(JSON.stringify(value, null, 2)), [value]);
  return <div className={`jsonEditor ${invalid ? "invalid" : ""} ${readOnly ? "readOnly" : ""}`}><textarea className="mono" value={text} readOnly={readOnly} aria-readonly={readOnly} onChange={(event) => { if (readOnly) return; const next = event.target.value; setText(next); try { onChange(JSON.parse(next)); setInvalid(false); } catch { setInvalid(true); } }} />{invalid && <span>Fix the JSON before continuing.</span>}</div>;
}

function InspectorSection({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) { return <section className="inspectorSection"><header><strong>{title}</strong>{description && <p>{description}</p>}</header><div className="sectionFields">{children}</div></section>; }
function PathSummary({ labels }: { labels: string[] }) { return <div className="pathSummary">{labels.map((label) => <span key={label} className={label.toLowerCase().includes("fail") || label === "No" ? "failure" : "success"}>{label}</span>)}</div>; }

type EditorProps = { node: UiWorkflowGraph["nodes"][number]; onConfigPatch: (patch: Record<string, unknown>) => void };
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
function buildDataSources(graph: UiWorkflowGraph | null, nodeId: string, runGraph: RunGraphSnapshot | null): DataSourceOption[] {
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

function latestNodeOutput(runGraph: RunGraphSnapshot | null, nodeId: string): JsonValue | undefined {
  if (!runGraph) return undefined;
  const execution = runGraph.executions
    .filter((item) => item.workflowNodeId === nodeId && item.outputPacketId)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
  return execution?.outputPacketId ? runGraph.packets.find((packet) => packet.id === execution.outputPacketId)?.valueJson : undefined;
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

function collectUpstreamIds(graph: UiWorkflowGraph, nodeId: string) {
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
function withoutSchemaProperty(schema: JsonSchema, property: string): JsonSchema {
  const next = structuredClone(schema);
  if (next.properties && typeof next.properties === "object" && !Array.isArray(next.properties)) delete (next.properties as Record<string, unknown>)[property];
  if (Array.isArray(next.required)) next.required = next.required.map(String).filter((name) => name !== property);
  return next;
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
