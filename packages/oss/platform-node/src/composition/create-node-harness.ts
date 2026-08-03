import path from "node:path";
import { NodeDefinitionRegistry, createDefaultNodeDefinitions, type NodeDefinition } from "@any-harness/node-schema";
import { NodeExecutorRegistry, type NodeExecutor } from "@any-harness/execution-engine";
import { createHarness, type HarnessClient } from "@any-harness/sdk";
import type { AgentProfile } from "@any-harness/sdk/api";
import { AgentRuntimeService } from "../agent/agent-runtime-service";
import { createEmptyAgentState } from "../agent/types";
import { NodeVmExpressionEvaluator } from "../environment/expression/node-vm-expression-evaluator";
import { RandomIdGenerator, SystemClock } from "../environment/runtime/id";
import { NodeWakeScheduler } from "../environment/runtime/node-wake-scheduler";
import { AgentNodeExecutor } from "../executors/agent/agent-node-executor";
import { ShellNodeExecutor } from "../executors/shell/shell-node-executor";
import { SqliteAgentStateStore } from "../persistence/sqlite/agent-state-store";
import { SqliteDatabase } from "../persistence/sqlite/database";
import { SqliteExecutionStore } from "../persistence/sqlite/execution-store";
import { SqliteWorkflowRepository } from "../persistence/sqlite/workflow-repository";
import { ShellRunnerService } from "../shell/shell-runner-service";

export interface CreateNodeHarnessOptions {
  dataDir: string;
  workspaceRoot: string;
  sqlJsWasmPath?: string;
  dependenciesRoot?: string;
  agentProfiles?: readonly AgentProfile[];
  nodeDefinitions?: readonly NodeDefinition[];
  nodeExecutors?: readonly NodeExecutor[];
}

export interface NodeHarness extends HarnessClient {
  readonly platform: {
    readonly agents: AgentRuntimeService;
    readonly shell: ShellRunnerService;
  };
}

export async function createNodeHarness(options: CreateNodeHarnessOptions): Promise<NodeHarness> {
  const database = new SqliteDatabase({
    filePath: path.join(options.dataDir, "any-harness-v1.sqlite"),
    wasmPath: options.sqlJsWasmPath ?? path.join(options.dependenciesRoot ?? process.cwd(), "node_modules", "sql.js", "dist", "sql-wasm.wasm"),
  });
  await database.open();

  const agentStore = new SqliteAgentStateStore(
    database,
    createEmptyAgentState([...(options.agentProfiles ?? [defaultCodexProfile()])]),
  );
  const agents = new AgentRuntimeService(agentStore);
  const shell = new ShellRunnerService();
  const defaultDefinitions = createDefaultNodeDefinitions().list();
  const definitions = new NodeDefinitionRegistry([...defaultDefinitions, ...(options.nodeDefinitions ?? [])]);
  const executors = new NodeExecutorRegistry([
    new AgentNodeExecutor(agents),
    new ShellNodeExecutor(shell),
    ...(options.nodeExecutors ?? []),
  ]);

  try {
    const client = createHarness({
      workflowRepository: new SqliteWorkflowRepository(database),
      executionStore: new SqliteExecutionStore(database),
      nodeDefinitions: definitions,
      nodeExecutors: executors,
      expressionEvaluator: new NodeVmExpressionEvaluator(),
      clock: new SystemClock(),
      idGenerator: new RandomIdGenerator(),
      workspaceRoot: () => path.resolve(options.workspaceRoot),
      wakeScheduler: new NodeWakeScheduler(),
      resources: [database, shell, agents],
    });
    await client.recover();
    return Object.assign(client, { platform: { agents, shell } });
  } catch (error) {
    await Promise.allSettled([agents.close(), shell.close(), database.close()]);
    throw error;
  }
}

function defaultCodexProfile(): AgentProfile {
  return {
    id: "codex-default",
    type: "codex",
    runtimeKind: "codex-app-server",
    name: "OpenAI Codex",
    commandPath: "codex",
    appServerArgs: [],
    defaultEnv: {},
    supportedModes: ["oneshot", "interactive"],
    defaultModel: "gpt-5.4-mini",
    approvalPolicy: "never",
    sandboxMode: "danger-full-access",
    networkAccess: true,
  };
}
