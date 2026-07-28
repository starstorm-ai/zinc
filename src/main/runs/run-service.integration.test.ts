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
import { createMemoryStore, fakeProfile, waitFor, workflowGraph } from "../testing/runtime-fixtures";
import { WorkflowService } from "../workflows/workflow-service";
import { RunService } from "./run-service";

describe("Workflow 0.3 end-to-end runtime", () => {
  it("starts from a Shell node, resolves downstream Agent bindings and persists packets, trace and Runtime MCP result", async () => {
    const store = createMemoryStore([fakeProfile]);
    const workflows = new WorkflowService(store);
    const runtimeMcp = new RuntimeMcpService(new AgentResultRepository(store), { listen: false });
    const agents = new AgentRuntimeService(store, [new FakeAgentServerConnector()], runtimeMcp);
    const executors = new NodeExecutorRegistry([new AgentNodeExecutor(agents), new ShellNodeExecutor(new ShellRunnerService())]);
    const runs = new RunService(store, workflows, executors);
    const graph = workflowGraph({
      nodes: [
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
            { target: "/prompt", value: { kind: "template", source: "Shell: {{ source.output.stdout }}" } },
            { target: "/cwd", value: { kind: "literal", value: process.cwd() } }
          ] }
        }
      ],
      edges: [
        { from: "prepare", to: "agent", outlet: "success" }
      ],
      maxConcurrency: 1
    });
    const workflow = await workflows.createDraft({ graph });
    await workflows.publish(workflow.id);
    const run = await runs.createAndStart({ workflowId: workflow.id, startNodeId: "prepare", payload: {} });
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "succeeded");

    const snapshot = await runs.getRunGraph(run.id);
    const shellExecution = snapshot.executions.find((item) => item.workflowNodeId === "prepare")!;
    const agentExecution = snapshot.executions.find((item) => item.workflowNodeId === "agent")!;
    const agentInput = snapshot.packets.find((packet) => packet.id === agentExecution.inputPacketId)?.valueJson;
    expect(agentInput).toEqual({
      systemPrompt: "",
      prompt: "Shell: shell-ready",
      cwd: process.cwd(),
      skills: [],
      mcp: {}
    });
    expect(shellExecution.outputJson).toEqual({ exitCode: 0, processStatus: "completed", stdout: "shell-ready", stderr: "" });
    expect(snapshot.nodes.find((node) => node.workflowNodeId === "prepare")?.processStatus).toBe("completed");
    expect(snapshot.packets.filter((packet) => packet.port === "nodeInput")).toHaveLength(2);
    expect(snapshot.packets.filter((packet) => packet.port === "nodeOutput")).toHaveLength(2);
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
        { id: "work", type: "shell", io: { stateWrites: [{ channel: "lastError", value: { kind: "path", source: "output.stderr" }, applyOn: ["failure"] }] } },
        { id: "recover", type: "shell", io: { bindings: [
          { target: "/command", value: { kind: "literal", value: "recover" } },
          { target: "/stdin", value: { kind: "path", source: "source.output.stderr" } }
        ] } }
      ],
      edges: [
        { from: "work", to: "recover", outlet: "failure" }
      ]
    });
    const workflow = await workflows.createDraft({ graph });
    await workflows.publish(workflow.id);
    const run = await runs.createAndStart({ workflowId: workflow.id, startNodeId: "work", payload: {} });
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
        { id: "entry", type: "shell" },
        { id: "gate", type: "if", config: { condition: { mode: "expression", expression: { language: "javascript", source: "input.enabled === 0" } } }, io: { bindings: [{ target: "/enabled", value: { kind: "path", source: "source.output.exitCode" } }] } },
        { id: "fork", type: "parallel", config: { joinId: "join", maxConcurrency: 2, failPolicy: "waitAll" } },
        { id: "left", type: "shell", io: { stateWrites: [{ channel: "branchLog", value: { kind: "path", source: "output.stdout" } }] } },
        { id: "right", type: "shell", io: { stateWrites: [{ channel: "branchLog", value: { kind: "path", source: "output.stdout" } }] } },
        { id: "join", type: "join", config: { gatewayId: "fork", waitFor: "all", mapping: { mode: "objectByBranch" } } },
        { id: "loop", type: "loop", config: { condition: { mode: "expression", expression: { language: "javascript", source: "input.iteration == null || input.iteration < 2" } }, maxIterations: 3 }, io: { bindings: [{ target: "/iteration", value: { kind: "path", source: "source.output.exitCode" }, optional: true }] } },
        { id: "body", type: "shell" }, { id: "done", type: "shell" }, { id: "disabled", type: "shell" }
      ],
      edges: [
        { from: "entry", to: "gate", outlet: "success" },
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
    const run = await runs.createAndStart({ workflowId: workflow.id, startNodeId: "entry", payload: {} });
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
        { id: "entry", type: "shell" },
        { id: "review", type: "approval", config: { message: "Ship this change?", options: ["approved", "rejected"] } },
        { id: "ship", type: "shell" },
        { id: "revise", type: "shell" }
      ],
      edges: [
        { from: "entry", to: "review", outlet: "success" },
        { from: "review", to: "ship", outlet: "approved" },
        { from: "review", to: "revise", outlet: "rejected" }
      ]
    });
    const workflow = await workflows.createDraft({ graph });
    await workflows.publish(workflow.id);
    const run = await runs.createAndStart({ workflowId: workflow.id, startNodeId: "entry", payload: {} });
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

  it("starts from a selected middle action, lets interactive input override bindings, and skips upstream nodes", async () => {
    const store = createMemoryStore();
    const workflows = new WorkflowService(store);
    const observed: Array<{ nodeId: string; input: unknown }> = [];
    const executor: NodeExecutor = {
      nodeTypes: ["shell"],
      async execute(context) {
        observed.push({ nodeId: context.node.id, input: context.input });
        return {
          status: "succeeded",
          output: { exitCode: 0, processStatus: "completed", stdout: context.node.id, stderr: "" },
          selectedOutlets: ["success"]
        };
      }
    };
    const runs = new RunService(store, workflows, new NodeExecutorRegistry([executor]));
    const graph = workflowGraph({
      nodes: [
        { id: "upstream", type: "shell" },
        { id: "middle", type: "shell", io: { bindings: [{ target: "/command", value: { kind: "literal", value: "configured" } }] } },
        { id: "downstream", type: "shell", io: { bindings: [{ target: "/command", value: { kind: "literal", value: "downstream" } }] } }
      ],
      edges: [
        { from: "upstream", to: "middle", outlet: "success" },
        { from: "middle", to: "downstream", outlet: "success" }
      ]
    });
    const workflow = await workflows.createDraft({ graph });
    await workflows.publish(workflow.id);

    const run = await runs.createAndStart({
      workflowId: workflow.id,
      startNodeId: "middle",
      payload: { command: "interactive" }
    });
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "succeeded");

    const snapshot = await runs.getRunGraph(run.id);
    expect(observed).toEqual([
      { nodeId: "middle", input: { command: "interactive" } },
      { nodeId: "downstream", input: { command: "downstream" } }
    ]);
    expect(snapshot.run).toMatchObject({ startNodeId: "middle", initialInputJson: { command: "interactive" } });
    expect(snapshot.nodes.find((node) => node.workflowNodeId === "upstream")?.status).toBe("skipped");
    expect(snapshot.executions.map((execution) => execution.workflowNodeId)).toEqual(["middle", "downstream"]);
  });

  it("fills the runtime working directory when an Agent is started from chat input", async () => {
    const store = createMemoryStore();
    const workflows = new WorkflowService(store);
    let observedInput: unknown;
    const executor: NodeExecutor = {
      nodeTypes: ["agent"],
      async execute(context) {
        observedInput = context.input;
        return { status: "succeeded", output: {}, selectedOutlets: ["success"] };
      }
    };
    const runs = new RunService(store, workflows, new NodeExecutorRegistry([executor]));
    const workflow = await workflows.createDraft({ graph: workflowGraph({
      nodes: [{ id: "agent", type: "agent" }],
      edges: []
    }) });
    await workflows.publish(workflow.id);

    const run = await runs.createAndStart({ workflowId: workflow.id, startNodeId: "agent", payload: { prompt: "Start here" } });
    await waitFor(async () => (await store.load()).runs.find((item) => item.id === run.id)?.status === "succeeded");

    expect(observedInput).toMatchObject({ prompt: "Start here", cwd: process.cwd() });
  });

  it("rejects unknown and control-flow run start nodes", async () => {
    const store = createMemoryStore();
    const workflows = new WorkflowService(store);
    const runs = new RunService(store, workflows, new NodeExecutorRegistry([]));
    const graph = workflowGraph({
      nodes: [
        { id: "action", type: "shell" },
        {
          id: "gate",
          type: "if",
          config: { condition: { mode: "expression", expression: { language: "javascript", source: "true" } } }
        },
        { id: "yes", type: "shell" },
        { id: "no", type: "shell" }
      ],
      edges: [
        { from: "action", to: "gate", outlet: "success" },
        { from: "gate", to: "yes", outlet: "true" },
        { from: "gate", to: "no", outlet: "false" }
      ]
    });
    const workflow = await workflows.createDraft({ graph });
    await workflows.publish(workflow.id);

    await expect(runs.createAndStart({ workflowId: workflow.id, startNodeId: "missing", payload: {} }))
      .rejects.toThrow("Run start node not found: missing");
    await expect(runs.createAndStart({ workflowId: workflow.id, startNodeId: "gate", payload: {} }))
      .rejects.toThrow("Run can only start from an Agent or Shell node: gate");
  });
});
