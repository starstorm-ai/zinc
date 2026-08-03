import type { CapabilityId, Clock, IdGenerator } from "@any-harness/core";
import type { NodeDefinitionRegistryPort } from "@any-harness/node-schema";
import {
  ExecutionCoordinator,
  type ExecutionStore,
  type ExpressionEvaluator,
  type NodeExecutorRegistryPort,
  type WakeScheduler,
} from "@any-harness/execution-engine";
import type { WorkflowRepository } from "@any-harness/workflow";
import type { HarnessClient } from "../api";
import { DefaultHarnessClient } from "../application/default-harness-client";
import { WorkflowApplicationService } from "../application/workflow-application-service";

export interface HarnessResource {
  close(): Promise<void> | void;
}

export interface CreateHarnessOptions {
  workflowRepository: WorkflowRepository;
  executionStore: ExecutionStore;
  nodeDefinitions: NodeDefinitionRegistryPort;
  nodeExecutors: NodeExecutorRegistryPort;
  expressionEvaluator: ExpressionEvaluator;
  clock: Clock;
  idGenerator: IdGenerator;
  workspaceRoot: () => string;
  wakeScheduler: WakeScheduler;
  capabilities?: readonly CapabilityId[];
  resources?: readonly HarnessResource[];
}

export function createHarness(options: CreateHarnessOptions): HarnessClient {
  const workflows = new WorkflowApplicationService(
    options.workflowRepository,
    options.clock,
    options.idGenerator,
    options.nodeDefinitions,
    options.capabilities,
  );
  const executions = new ExecutionCoordinator(
    options.executionStore,
    workflows,
    options.nodeExecutors,
    options.expressionEvaluator,
    options.clock,
    options.idGenerator,
    options.workspaceRoot,
    options.wakeScheduler,
    options.capabilities,
  );
  return new DefaultHarnessClient(workflows, executions, options.nodeDefinitions, options.resources ?? []);
}
