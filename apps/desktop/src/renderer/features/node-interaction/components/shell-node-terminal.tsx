import React, { useMemo, useRef, useState } from "react";
import { Button, Spinner, Tooltip } from "@fluentui/react-components";
import { Stop16Regular } from "@fluentui/react-icons";
import type { ExecutionSnapshot } from "@any-harness/execution-engine";
import type { EditableWorkflowGraph } from "@any-harness/workflow";
import { collectShellTranscript } from "../shell-transcript";
import "./shell-node-terminal.css";

export function ShellNodeTerminal({
  node,
  runSnapshot,
  runNode,
  active,
  stopping,
  error,
  onSend,
  onStop
}: {
  node: EditableWorkflowGraph["nodes"][number];
  runSnapshot: ExecutionSnapshot | null;
  runNode?: ExecutionSnapshot["nodeSummaries"][number];
  active: boolean;
  stopping: boolean;
  error: string;
  onSend: (commandLine: string) => Promise<void>;
  onStop: () => Promise<void>;
}) {
  const [command, setCommand] = useState("");
  const commandInputRef = useRef<HTMLInputElement>(null);
  const transcript = useMemo(() => collectShellTranscript(runSnapshot?.events ?? [], node.id), [runSnapshot, node.id]);
  const latestExecution = [...(runSnapshot?.attempts ?? [])].reverse().find((execution) => execution.workflowNodeId === node.id);
  const inputPacket = runSnapshot?.packets.find((packet) => packet.id === latestExecution?.inputPacketId);
  const resolvedInput = asRecord(inputPacket?.value);
  const commandLine = String(resolvedInput.commandLine ?? "");
  const configuredCommand = String(resolvedInput.command ?? "").trim();
  const configuredArgs = Array.isArray(resolvedInput.args)
    ? resolvedInput.args.filter((value): value is string => typeof value === "string")
    : [];
  const configuredCommandLine = [configuredCommand, ...configuredArgs].filter(Boolean).join(" ");
  const configuredCwd = literalBindingValue(node, "/cwd");
  const cwd = typeof resolvedInput.cwd === "string" && resolvedInput.cwd.trim()
    ? resolvedInput.cwd.trim()
    : typeof configuredCwd === "string" && configuredCwd.trim()
      ? configuredCwd.trim()
      : "~";
  const prompt = `${cwd} %`;
  const submit = () => {
    const next = command.trim();
    if (active) return;
    setCommand("");
    void onSend(next);
  };

  return (
    <div className="shellTerminal">
      <div className="terminalViewport" role="log" aria-live="polite" onClick={() => commandInputRef.current?.focus()}>
        {configuredCommandLine && <div className="terminalCommand"><span>{prompt}</span> {configuredCommandLine}</div>}
        {commandLine && <div className="terminalCommand"><span>{prompt}</span> {commandLine}</div>}
        {transcript.length > 0 && (
          <div className="terminalOutput">
            {transcript.map((item) => <span key={item.id} className={item.stream === "stderr" ? "terminalErrorOutput" : ""}>{item.chunk}</span>)}
          </div>
        )}
        {!active && runNode?.status === "succeeded" && <div className="terminalExit">Process exited successfully.</div>}
        {!active && runNode?.status === "failed" && <div className="terminalExit failed">Process failed.</div>}
        {error && <div className="terminalExit failed">{error}</div>}
        <div className={`terminalInputLine ${active ? "disabled" : ""}`}>
          <span title={cwd}>{prompt}</span>
          <input
            ref={commandInputRef}
            type="text"
            aria-label={`Command for ${node.name}`}
            autoComplete="off"
            autoFocus
            spellCheck={false}
            value={command}
            disabled={active}
            onChange={(event) => setCommand(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                submit();
              }
            }}
          />
          {active && (
            <Tooltip content={stopping ? "Stopping workflow" : "Stop workflow"} relationship="label">
              <Button
                className="terminalStop"
                appearance="subtle"
                size="small"
                aria-label={stopping ? "Stopping workflow" : "Stop workflow"}
                type="button"
                disabled={stopping}
                onClick={(event) => {
                  event.stopPropagation();
                  void onStop();
                }}
                icon={stopping ? <Spinner size="tiny" /> : <Stop16Regular />}
              />
            </Tooltip>
          )}
        </div>
      </div>
    </div>
  );
}

function literalBindingValue(node: EditableWorkflowGraph["nodes"][number], target: string) {
  const value = node.io.bindings.find((binding) => binding.target === target)?.value;
  return value?.kind === "literal" ? value.value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
