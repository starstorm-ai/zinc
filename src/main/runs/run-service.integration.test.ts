import { describe, expect, it } from "vitest";
import { AgentRuntimeService } from "../agents/agent-runtime-service";
import { FakeAgentServerConnector } from "../agents/connectors/fake/connector";
import { AgentResultRepository } from "../agents/runtime-mcp/result-repository";
import { RuntimeMcpService } from "../agents/runtime-mcp/runtime-mcp-service";
import { AgentNodeExecutor } from "../nodes/agent/agent-node-executor";
import type { NodeExecutor } from "../nodes/core/node-executor";
import { NodeExecutorRegistry } from "../nodes/core/node-executor-registry";
import { ShellNodeExecutor } from "../nodes/shell/shell-node-executor";
import { ShellRunnerService } from "../shell/shell-runner-service";
import { createMemoryStore, fakeProfile, startNode, waitFor, workflowGraph } from "../testing/runtime-fixtures";
import { WorkflowService } from "../workflows/workflow-service";
import { RunService } from "./run-service";

describe("Workflow 0.3 end-to-end runtime", () => {
  it("resolves Start -> Shell -> Agent bindings and persists packets, trace and Runtime MCP result", async () => {
    const store = createMemoryStore([fakeProfile]);
    const workflows = new WorkflowService(store);
    const runtimeMcp = new RuntimeMcpService(new AgentResultRepository(store), { listen: false });
    const agents = new AgentRuntimeService(store, [new FakeAgentServerConnector()], runtimeMcp);
    const executors = new NodeExecutorRegistry([new AgentNodeExecutor(agents), new ShellNodeExecutor(new ShellRunnerService())]);
    const runs = new RunService(store, workflows, executors);
    const startSchema = { type: "object", properties: { task: { type: "string" } }, required: ["task"], additionalProperties: false };
    const graph = workflowGraph({
      nodes: [
        startNode(startSchema),
        {
          id: "prepare", type: "shell",
          io: { bindings: [
            { target: "/command", value: { kind: "literal", value: process.execPath } },
            { target: "/args", value: { kind: "literal", value: ["-e", "process.stdout.write('shell-ready')"] } }
          ] },
          config: { permissions: { destructiveCommands: "allow" } }
        },
        {
          id: "agent", type: "agent",
          config: { agentProfileId: "fake-default", result: { mode: "structuredRequired" } },
          io: { bindings: [
            { target: "/prompt", value: { kind: "template", source: "Task: {{ steps[\"start\"].output.task }}. Shell: {{ source.output.stdout }}" } },
            { target: "/cwd", value: { kind: "literal", value: process.cwd() } }
          ] }
        }
      ],
      edges: [
        { from: "start", to: "prepare", outlet: "default" },
        { from: "prepare", to: "agent", outlet: "success" }
      ],
      maxConcurrency: 1
    });
    const workflow = await workflows.createDraft({ graph });
    await workflows.publish(workflow.id);
    const run = await runs.createAndStart({ workflowId: workflow.id, payload: { task: "Implement retry guard" } });
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "succeeded");

    const snapshot = await runs.getRunGraph(run.id);
    const shellExecution = snapshot.executions.find((item) => item.workflowNodeId === "prepare")!;
    const agentExecution = snapshot.executions.find((item) => item.workflowNodeId === "agent")!;
    const agentInput = snapshot.packets.find((packet) => packet.id === agentExecution.inputPacketId)?.valueJson;
    expect(agentInput).toEqual({
      systemPrompt: "",
      prompt: "Task: Implement retry guard. Shell: shell-ready",
      cwd: process.cwd(),
      skills: [],
      mcp: {}
    });
    expect(shellExecution.outputJson).toEqual({ exitCode: 0, processStatus: "completed", stdout: "shell-ready", stderr: "" });
    expect(snapshot.nodes.find((node) => node.workflowNodeId === "prepare")?.processStatus).toBe("completed");
    expect(snapshot.packets.filter((packet) => packet.port === "nodeInput")).toHaveLength(3);
    expect(snapshot.packets.filter((packet) => packet.port === "nodeOutput")).toHaveLength(3);
    expect(agentExecution.outputJson).toEqual({ ok: true });
    expect(snapshot.nodes.find((node) => node.workflowNodeId === "agent")).toMatchObject({ status: "succeeded", agentReportedOutcome: "success" });
    expect((await store.load()).agentResultSubmissions.at(-1)).toMatchObject({ resultStatus: "pass", status: "finalized" });
    expect(snapshot.events.map((event) => event.type)).toEqual(expect.arrayContaining(["agent.message", "agent.mcp.call", "agent.result.submission", "run.completed"]));
  });

  it("routes a final action failure and applies failure stateWrites without changing the failed execution", async () => {
    const store = createMemoryStore();
    const workflows = new WorkflowService(store);
    const failing: NodeExecutor = {
      nodeTypes: ["shell"],
      async execute(context) {
        if (context.node.id === "recover") {
          return {
            status: "succeeded", output: { exitCode: 0, processStatus: "completed", stdout: "recovered", stderr: "" },
            selectedOutlets: ["success"]
          };
        }
        const message = "expected failure";
        return {
          status: "failed", output: { exitCode: 2, processStatus: "failed", stdout: "partial", stderr: message },
          error: { code: "EXPECTED", message }, retryable: false, selectedOutlets: ["failure"]
        };
      }
    };
    const runs = new RunService(store, workflows, new NodeExecutorRegistry([failing]));
    const graph = workflowGraph({
      state: { channels: { lastError: { schema: { type: "string" }, scope: "run", reducer: { kind: "replace" }, initial: "" } } },
      nodes: [
        startNode(),
        { id: "work", type: "shell", io: { stateWrites: [{ channel: "lastError", value: { kind: "path", source: "output.stderr" }, applyOn: ["failure"] }] } },
        { id: "recover", type: "shell", io: { bindings: [
          { target: "/command", value: { kind: "literal", value: "recover" } },
          { target: "/stdin", value: { kind: "path", source: "source.output.stderr" } }
        ] } }
      ],
      edges: [
        { from: "start", to: "work", outlet: "default" },
        { from: "work", to: "recover", outlet: "failure" }
      ]
    });
    const workflow = await workflows.createDraft({ graph });
    await workflows.publish(workflow.id);
    const run = await runs.createAndStart({ workflowId: workflow.id, payload: {} });
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "succeeded");

    const snapshot = await runs.getRunGraph(run.id);
    expect(snapshot.executions.find((item) => item.workflowNodeId === "work")).toMatchObject({ status: "failed", failureDisposition: "routed" });
    expect(snapshot.executions.find((item) => item.workflowNodeId === "recover")?.status).toBe("succeeded");
    expect(snapshot.stateSnapshots.at(-1)?.valueJson.lastError).toBe("expected failure");
    expect(snapshot.stateUpdates).toHaveLength(1);
  });

  it("orchestrates If, Parallel/Join and bounded Loop with durable control tokens", async () => {
    const store = createMemoryStore();
    const workflows = new WorkflowService(store);
    const action: NodeExecutor = {
      nodeTypes: ["shell"],
      async execute(context) {
        return {
          status: "succeeded",
          output: { exitCode: context.iteration ?? 0, processStatus: "completed", stdout: context.node.id, stderr: "" },
          selectedOutlets: ["success"]
        };
      }
    };
    const runs = new RunService(store, workflows, new NodeExecutorRegistry([action]));
    const graph = workflowGraph({
      state: { channels: { branchLog: { schema: { type: "array", items: { type: "string" } }, scope: "run", reducer: { kind: "append", input: "item" }, initial: ["base"] } } },
      nodes: [
        startNode({ type: "object", properties: { enabled: { type: "boolean" } }, required: ["enabled"] }),
        { id: "gate", type: "if", config: { condition: { mode: "expression", expression: { language: "javascript", source: "input.enabled === true" } } }, io: { bindings: [{ target: "/enabled", value: { kind: "path", source: "source.output.enabled" } }] } },
        { id: "fork", type: "parallel", config: { joinId: "join", maxConcurrency: 2, failPolicy: "waitAll" } },
        { id: "left", type: "shell", io: { stateWrites: [{ channel: "branchLog", value: { kind: "path", source: "output.stdout" } }] } },
        { id: "right", type: "shell", io: { stateWrites: [{ channel: "branchLog", value: { kind: "path", source: "output.stdout" } }] } },
        { id: "join", type: "join", config: { gatewayId: "fork", waitFor: "all", mapping: { mode: "objectByBranch" } } },
        { id: "loop", type: "loop", config: { condition: { mode: "expression", expression: { language: "javascript", source: "input.iteration == null || input.iteration < 2" } }, maxIterations: 3 }, io: { bindings: [{ target: "/iteration", value: { kind: "path", source: "source.output.exitCode" }, optional: true }] } },
        { id: "body", type: "shell" }, { id: "done", type: "shell" }, { id: "disabled", type: "shell" }
      ],
      edges: [
        { from: "start", to: "gate", outlet: "default" },
        { from: "gate", to: "fork", outlet: "true" }, { from: "gate", to: "disabled", outlet: "false" },
        { from: "fork", to: "left", outlet: "left" }, { from: "fork", to: "right", outlet: "right" },
        { from: "left", to: "join", outlet: "success" }, { from: "right", to: "join", outlet: "success" },
        { from: "join", to: "loop", outlet: "default" },
        { from: "loop", to: "body", outlet: "body" }, { from: "body", to: "loop", outlet: "success" },
        { from: "loop", to: "done", outlet: "done" }
      ]
    });
    const workflow = await workflows.createDraft({ graph });
    await workflows.publish(workflow.id);
    const run = await runs.createAndStart({ workflowId: workflow.id, payload: { enabled: true } });
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "succeeded");

    const snapshot = await runs.getRunGraph(run.id);
    const gateExecution = snapshot.executions.find((item) => item.workflowNodeId === "gate");
    expect(snapshot.packets.find((item) => item.id === gateExecution?.outputPacketId)?.valueJson).toEqual({});
    expect(snapshot.joinArrivals.map((item) => item.branchId).sort()).toEqual(["left", "right"]);
    expect(snapshot.executions.filter((item) => item.workflowNodeId === "loop")).toHaveLength(3);
    expect(snapshot.executions.filter((item) => item.workflowNodeId === "loop").map((item) => item.outputJson)).toEqual([{}, {}, {}]);
    expect(snapshot.executions.filter((item) => item.workflowNodeId === "loop").map((item) => item.selectedOutlets)).toEqual([["body"], ["body"], ["done"]]);
    expect(snapshot.executions.filter((item) => item.workflowNodeId === "body")).toHaveLength(2);
    expect(snapshot.scopes.find((item) => item.kind === "parallel")?.status).toBe("completed");
    expect(snapshot.scopes.find((item) => item.kind === "loop")?.iteration).toBe(2);
    expect(snapshot.stateSnapshots.at(-1)?.valueJson.branchLog).toEqual(["base", "left", "right"]);
    expect(snapshot.tokens.every((token) => ["consumed", "canceled"].includes(token.status))).toBe(true);
  });

  it("routes a rejected Approval through its rejected outlet", async () => {
    const store = createMemoryStore();
    const workflows = new WorkflowService(store);
    const terminal: NodeExecutor = {
      nodeTypes: ["shell"],
      async execute() {
        return {
          status: "succeeded",
          output: { exitCode: 0, processStatus: "completed", stdout: "", stderr: "" },
          selectedOutlets: ["success"]
        };
      }
    };
    const runs = new RunService(store, workflows, new NodeExecutorRegistry([terminal]));
    const graph = workflowGraph({
      nodes: [
        startNode(),
        { id: "review", type: "approval", config: { message: "Ship this change?", options: ["approved", "rejected"] } },
        { id: "ship", type: "shell" },
        { id: "revise", type: "shell" }
      ],
      edges: [
        { from: "start", to: "review", outlet: "default" },
        { from: "review", to: "ship", outlet: "approved" },
        { from: "review", to: "revise", outlet: "rejected" }
      ]
    });
    const workflow = await workflows.createDraft({ graph });
    await workflows.publish(workflow.id);
    const run = await runs.createAndStart({ workflowId: workflow.id, payload: {} });
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "waiting");

    await runs.resolveApproval(run.id, "review", "rejected");
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "succeeded");

    const snapshot = await runs.getRunGraph(run.id);
    expect(snapshot.executions.find((item) => item.workflowNodeId === "review")).toMatchObject({
      status: "succeeded",
      outputJson: { decision: "rejected" },
      selectedOutlets: ["rejected"]
    });
    expect(snapshot.executions.find((item) => item.workflowNodeId === "revise")?.status).toBe("succeeded");
    expect(snapshot.executions.some((item) => item.workflowNodeId === "ship")).toBe(false);
    const approvalPackets = snapshot.packets.filter((packet) => packet.executionId === snapshot.executions.find((item) => item.workflowNodeId === "review")?.id && packet.port === "nodeOutput");
    expect(approvalPackets).toHaveLength(2);
    expect(approvalPackets.at(-1)?.metadataJson?.supersedesPacketId).toBe(approvalPackets[0].id);
  });
});
