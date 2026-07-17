import React, { useMemo, useState } from "react";
import type { BindingValue, FieldBinding, JsonSchema, UiWorkflowGraph, WorkflowNodeType } from "../shared/types";

type AgentDetection = { profile: { id: string; name: string }; installed: boolean; modes: string[] };
const inspectorModeStorageKey = "any-harness.inspector-advanced";

export function NodeInspectorV03({
  node,
  graph,
  agents,
  onPatch,
  onConfigPatch
}: {
  node: UiWorkflowGraph["nodes"][number];
  graph: UiWorkflowGraph | null;
  agents: AgentDetection[];
  onPatch: (patch: Partial<UiWorkflowGraph["nodes"][number]>) => void;
  onConfigPatch: (patch: Record<string, unknown>) => void;
}) {
  const [advanced, setAdvanced] = useState(() => window.localStorage.getItem(inspectorModeStorageKey) === "true");
  React.useEffect(() => window.localStorage.setItem(inspectorModeStorageKey, String(advanced)), [advanced]);
  const updateIo = (patch: Partial<typeof node.io>) => onPatch({ io: { ...node.io, ...patch } });
  const setBinding = (target: string, value: BindingValue) => {
    const existing = node.io.bindings.find((binding) => binding.target === target);
    const bindings = existing
      ? node.io.bindings.map((binding) => binding.target === target ? { ...binding, value } : binding)
      : [...node.io.bindings, { target, value }];
    updateIo({ bindings });
  };
  const dataSources = useMemo(() => buildDataSources(graph, node.id), [graph, node.id]);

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
      {node.type === "agent" && <AgentEditor node={node} agents={agents} setBinding={setBinding} updateIo={updateIo} onConfigPatch={onConfigPatch} />}
      {(node.type === "shell" || node.type === "verify") && <ShellEditor node={node} setBinding={setBinding} onConfigPatch={onConfigPatch} />}
      {node.type === "if" && <IfEditor node={node} onConfigPatch={onConfigPatch} />}
      {node.type === "parallel" && <ParallelEditor node={node} graph={graph} onConfigPatch={onConfigPatch} />}
      {node.type === "join" && <JoinEditor node={node} graph={graph} onConfigPatch={onConfigPatch} />}
      {node.type === "loop" && <LoopEditor node={node} onConfigPatch={onConfigPatch} />}
      {node.type === "approval" && <ApprovalEditor node={node} onConfigPatch={onConfigPatch} />}

      {node.type !== "start" && (
        <InspectorSection title="Input data" description="Choose where this step receives each value.">
          <BindingEditor bindings={node.io.bindings} sources={dataSources} onChange={(bindings) => updateIo({ bindings })} />
        </InspectorSection>
      )}

      {advanced && (
        <>
          <InspectorSection title="Input contract" description="The resolved input must match this schema before execution.">
            <JsonEditor value={node.io.inputSchema} onChange={(inputSchema) => updateIo({ inputSchema: inputSchema as JsonSchema })} />
          </InspectorSection>
          <InspectorSection title="Result contract" description="Every execution writes an immutable output packet using this schema.">
            <JsonEditor value={node.io.outputSchema} onChange={(outputSchema) => updateIo({ outputSchema: outputSchema as JsonSchema })} />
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
      <InspectorSection title="Run fields" description="These fields appear when a run starts.">
        <SchemaFieldBuilder schema={node.io.inputSchema} onChange={(inputSchema) => {
          updateIo({ inputSchema, outputSchema: output.mode === "mapping" ? node.io.outputSchema : inputSchema });
          onConfigPatch({ inputSchema });
        }} />
      </InspectorSection>
      <InspectorSection title="Output">
        <label>Share with the next step<select value={String(output.mode ?? "passthrough")} onChange={(event) => onConfigPatch({ output: { ...output, mode: event.target.value } })}>
          <option value="passthrough">All run fields</option><option value="mapping">Selected fields</option>
        </select></label>
      </InspectorSection>
    </>
  );
}

function AgentEditor({ node, agents, setBinding, updateIo, onConfigPatch }: EditorProps & { agents: AgentDetection[]; setBinding: (target: string, value: BindingValue) => void; updateIo: (patch: Partial<UiWorkflowGraph["nodes"][number]["io"]>) => void }) {
  const result = asRecord(node.config.result);
  const policy = asRecord(result.statusPolicy);
  const prompt = node.io.bindings.find((binding) => binding.target === "/prompt")?.value;
  return (
    <>
      <InspectorSection title="Agent">
        <label>Agent profile<select value={String(node.config.agentProfileId ?? "")} onChange={(event) => onConfigPatch({ agentProfileId: event.target.value })}>
          <option value="" disabled>Select an agent</option>
          {agents.map((agent) => <option key={agent.profile.id} value={agent.profile.id}>{agent.profile.name}{agent.installed ? "" : " (unavailable)"}</option>)}
        </select></label>
      </InspectorSection>
      <InspectorSection title="Task" description="Use {{ source.output.field }} to insert data from the previous step.">
        <textarea className="taskEditor" value={bindingText(prompt)} onChange={(event) => setBinding("/prompt", event.target.value.includes("{{") ? { kind: "template", source: event.target.value } : { kind: "literal", value: event.target.value })} />
      </InspectorSection>
      <InspectorSection title="Completion result">
        <label>Result format<select value={String(result.mode ?? "structuredRequired")} onChange={(event) => onConfigPatch({ result: { ...result, mode: event.target.value } })}>
          <option value="structuredRequired">Structured result required</option><option value="structuredOptional">Structured when available</option><option value="textOnly">Text response only</option>
        </select></label>
        {result.mode !== "textOnly" && <SchemaFieldBuilder schema={(result.dataSchema as JsonSchema | undefined) ?? { type: "object", properties: {}, additionalProperties: false }} onChange={(dataSchema) => {
          onConfigPatch({ result: { ...result, dataSchema } });
          updateIo({ outputSchema: actionOutputSchema(dataSchema) });
        }} compact />}
        <div className="fieldRow">
          <label>Partial result<select value={String(policy.partial ?? "failure")} onChange={(event) => onConfigPatch({ result: { ...result, statusPolicy: { ...policy, partial: event.target.value } } })}><option value="failure">Failure path</option><option value="success">Success path</option></select></label>
          <label>Blocked<select value={String(policy.blocked ?? "wait")} onChange={(event) => onConfigPatch({ result: { ...result, statusPolicy: { ...policy, blocked: event.target.value } } })}><option value="wait">Wait for action</option><option value="failure">Failure path</option></select></label>
        </div>
      </InspectorSection>
      <PathSummary labels={["Success", "Failure"]} />
    </>
  );
}

function ShellEditor({ node, setBinding, onConfigPatch }: EditorProps & { setBinding: (target: string, value: BindingValue) => void }) {
  const output = asRecord(node.config.output);
  const success = asRecord(node.config.successPolicy);
  const permissions = asRecord(node.config.permissions);
  const command = node.io.bindings.find((binding) => binding.target === "/command")?.value;
  const args = node.io.bindings.find((binding) => binding.target === "/args")?.value;
  return (
    <>
      <InspectorSection title="Command">
        <label>Executable<input className="mono" value={bindingText(command)} onChange={(event) => setBinding("/command", { kind: "literal", value: event.target.value })} /></label>
        <label>Arguments<input className="mono" value={Array.isArray(bindingLiteral(args)) ? (bindingLiteral(args) as JsonValue[]).join(" ") : ""} onChange={(event) => setBinding("/args", { kind: "literal", value: splitArgs(event.target.value) })} /></label>
      </InspectorSection>
      <InspectorSection title="Success">
        <label>Successful exit codes<input value={Array.isArray(success.exitCodes) ? success.exitCodes.join(", ") : "0"} onChange={(event) => onConfigPatch({ successPolicy: { ...success, exitCodes: event.target.value.split(",").map(Number).filter(Number.isFinite) } })} /></label>
        <label className="checkLine"><input type="checkbox" checked={Boolean(success.failOnStderr)} onChange={(event) => onConfigPatch({ successPolicy: { ...success, failOnStderr: event.target.checked } })} />Treat stderr as failure</label>
      </InspectorSection>
      <InspectorSection title="Result">
        <label>Parse stdout<select value={String(output.parse ?? "text")} onChange={(event) => onConfigPatch({ output: { ...output, parse: event.target.value } })}><option value="text">Text</option><option value="json">JSON</option></select></label>
        <label className="checkLine"><input type="checkbox" checked={Boolean(permissions.requiresApproval)} onChange={(event) => onConfigPatch({ permissions: { ...permissions, requiresApproval: event.target.checked } })} />Ask before running</label>
      </InspectorSection>
      <PathSummary labels={["Success", "Failure"]} />
    </>
  );
}

function IfEditor({ node, onConfigPatch }: EditorProps) {
  const condition = asRecord(node.config.condition);
  const expression = asRecord(condition.expression);
  const mode = String(condition.mode ?? "expression");
  return (
    <InspectorSection title="Condition">
      <div className="modeSwitch compact"><button className={mode === "rules" ? "active" : ""} onClick={() => onConfigPatch({ condition: { mode: "rules", combinator: "all", rules: [{ left: "input.value", operator: "equals", right: true }] } })}>Rules</button><button className={mode !== "rules" ? "active" : ""} onClick={() => onConfigPatch({ condition: { mode: "expression", expression: { language: "javascript", source: "input.value === true" } } })}>Formula</button></div>
      {mode === "rules" ? <JsonEditor value={condition.rules ?? []} onChange={(rules) => onConfigPatch({ condition: { ...condition, rules } })} /> : <label>JavaScript expression<textarea className="mono" value={String(expression.source ?? "")} onChange={(event) => onConfigPatch({ condition: { mode: "expression", expression: { language: "javascript", source: event.target.value } } })} /></label>}
      <PathSummary labels={["Yes", "No"]} />
    </InspectorSection>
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

function BindingEditor({ bindings, sources, onChange }: { bindings: FieldBinding[]; sources: Array<{ label: string; value: string }>; onChange: (bindings: FieldBinding[]) => void }) {
  const update = (index: number, binding: FieldBinding) => onChange(bindings.map((item, itemIndex) => itemIndex === index ? binding : item));
  return <div className="bindingList">{bindings.map((binding, index) => <div className="bindingRow" key={`${binding.target}-${index}`}><input className="mono bindingTarget" value={binding.target} onChange={(event) => update(index, { ...binding, target: event.target.value })} /><select value={binding.value.kind === "path" ? binding.value.source : "custom"} onChange={(event) => event.target.value !== "custom" && update(index, { ...binding, value: { kind: "path", source: event.target.value } })}><option value="custom">Custom value</option>{sources.map((source) => <option key={source.value} value={source.value}>{source.label}</option>)}</select><input value={bindingText(binding.value)} onChange={(event) => update(index, { ...binding, value: { kind: "literal", value: event.target.value } })} /><button className="iconTextButton" title="Remove binding" onClick={() => onChange(bindings.filter((_, itemIndex) => itemIndex !== index))}>×</button></div>)}<button className="secondaryAction" onClick={() => onChange([...bindings, { target: "/field", value: { kind: "literal", value: "" } }])}>Add input</button></div>;
}

function SchemaFieldBuilder({ schema, onChange, compact = false }: { schema: JsonSchema; onChange: (schema: JsonSchema) => void; compact?: boolean }) {
  const properties = asRecord(schema.properties);
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  const rows = Object.entries(properties);
  const rename = (oldName: string, name: string) => { const next = { ...properties }; const value = next[oldName]; delete next[oldName]; next[name] = value; const nextRequired = [...required].map((item) => item === oldName ? name : item); onChange({ ...schema, type: "object", properties: next, required: nextRequired }); };
  return <div className={`schemaBuilder ${compact ? "compact" : ""}`}>{rows.map(([name, definition]) => { const field = asRecord(definition); return <div className="schemaField" key={name}><input value={name} onChange={(event) => rename(name, event.target.value)} /><select value={String(field.type ?? "string")} onChange={(event) => onChange({ ...schema, properties: { ...properties, [name]: { ...field, type: event.target.value } } })}><option value="string">Text</option><option value="number">Number</option><option value="integer">Whole number</option><option value="boolean">Yes / No</option><option value="object">Object</option><option value="array">List</option></select><label className="fieldRequired"><input type="checkbox" checked={required.has(name)} onChange={(event) => { const next = new Set(required); event.target.checked ? next.add(name) : next.delete(name); onChange({ ...schema, required: [...next] }); }} />Required</label><button className="iconTextButton" title="Remove field" onClick={() => { const next = { ...properties }; delete next[name]; onChange({ ...schema, properties: next, required: [...required].filter((item) => item !== name) }); }}>×</button></div>; })}<button className="secondaryAction" onClick={() => { let index = rows.length + 1; let name = `field${index}`; while (properties[name]) name = `field${++index}`; onChange({ ...schema, type: "object", properties: { ...properties, [name]: { type: "string" } }, required: [...required], additionalProperties: false }); }}>Add field</button></div>;
}

function JsonEditor({ value, onChange }: { value: unknown; onChange: (value: unknown) => void }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [invalid, setInvalid] = useState(false);
  React.useEffect(() => setText(JSON.stringify(value, null, 2)), [value]);
  return <div className={`jsonEditor ${invalid ? "invalid" : ""}`}><textarea className="mono" value={text} onChange={(event) => { const next = event.target.value; setText(next); try { onChange(JSON.parse(next)); setInvalid(false); } catch { setInvalid(true); } }} />{invalid && <span>Fix the JSON before continuing.</span>}</div>;
}

function InspectorSection({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) { return <section className="inspectorSection"><header><strong>{title}</strong>{description && <p>{description}</p>}</header><div className="sectionFields">{children}</div></section>; }
function PathSummary({ labels }: { labels: string[] }) { return <div className="pathSummary">{labels.map((label) => <span key={label} className={label.toLowerCase().includes("fail") || label === "No" ? "failure" : "success"}>{label}</span>)}</div>; }

type EditorProps = { node: UiWorkflowGraph["nodes"][number]; onConfigPatch: (patch: Record<string, unknown>) => void };
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
function buildDataSources(graph: UiWorkflowGraph | null, nodeId: string) { const items = [{ label: "Previous step output", value: "source.output" }, { label: "Shared data", value: "state.run" }]; for (const node of graph?.nodes ?? []) if (node.id !== nodeId) items.push({ label: `${node.name} result`, value: `steps[${JSON.stringify(node.id)}].output` }); return items; }
function bindingText(value?: BindingValue) { if (!value) return ""; if (value.kind === "literal") return typeof value.value === "string" ? value.value : JSON.stringify(value.value); if (value.kind === "path") return value.source; if (value.kind === "template" || value.kind === "expression") return value.source; return ""; }
function bindingLiteral(value?: BindingValue) { return value?.kind === "literal" ? value.value : undefined; }
function splitArgs(value: string) { return value.match(/(?:[^\s"]+|"[^"]*")+/g)?.map((item) => item.replace(/^"|"$/g, "")) ?? []; }
function actionOutputSchema(resultSchema: JsonSchema): JsonSchema { return { type: "object", properties: { status: { enum: ["pass", "failure", "partial", "blocked"] }, summary: { type: "string" }, result: resultSchema, error: { type: "object" }, artifacts: { type: "array" }, blocking: { type: "object" } }, required: ["status", "summary"], additionalProperties: true }; }
function asRecord(value: unknown): Record<string, unknown> { return isRecord(value) ? value : {}; }
function isRecord(value: unknown): value is Record<string, unknown> { return Boolean(value && typeof value === "object" && !Array.isArray(value)); }
