import type {
  ControlScopeRecord,
  JoinArrivalRecord,
  NodeExecutionRecord,
  RunGraphSnapshot,
  WorkflowNode,
  WorkflowNodeType
} from "../../../shared/types";
import { evaluateWorkflowExpression } from "./expression";

export interface ControlNodeContext {
  node: WorkflowNode;
  execution: NodeExecutionRecord;
  snapshot: RunGraphSnapshot;
  scope?: ControlScopeRecord;
  arrivals?: JoinArrivalRecord[];
}

export type ControlNodeOutcome =
  | { type: "route"; outlet: "true" | "false"; output: unknown }
  | { type: "fork"; joinId: string; branches: Array<{ branchId: string; edgeId: string; targetNodeId: string }>; maxConcurrency: number; failPolicy: string }
  | { type: "wait"; reason: "barrier"; arrived: number; expected: number }
  | { type: "release"; waitFor: "all" | "any"; winnerBranchId?: string }
  | { type: "iterate"; iteration: number; maxIterations: number; edgeId: string; targetNodeId: string }
  | { type: "exit_loop"; iteration: number; maxIterations: number; limitReached: boolean; edgeId: string; targetNodeId: string }
  | { type: "fail"; code: string; message: string; details?: unknown };

export interface ControlNodeHandler {
  readonly nodeTypes: readonly WorkflowNodeType[];
  evaluate(context: ControlNodeContext): ControlNodeOutcome;
}

export interface ControlNodeHandlerPort {
  has(nodeType: WorkflowNodeType): boolean;
  evaluate(context: ControlNodeContext): ControlNodeOutcome;
}

export class ControlNodeHandlerRegistry implements ControlNodeHandlerPort {
  private readonly handlers = new Map<WorkflowNodeType, ControlNodeHandler>();

  constructor(handlers: ControlNodeHandler[]) {
    for (const handler of handlers) {
      for (const nodeType of handler.nodeTypes) {
        if (this.handlers.has(nodeType)) throw new Error(`Duplicate control node handler for type: ${nodeType}`);
        this.handlers.set(nodeType, handler);
      }
    }
  }

  has(nodeType: WorkflowNodeType) {
    return this.handlers.has(nodeType);
  }

  evaluate(context: ControlNodeContext) {
    const handler = this.handlers.get(context.node.type);
    if (!handler) return { type: "fail", code: "CONTROL_HANDLER_NOT_FOUND", message: `No control handler for ${context.node.type}` } as const;
    return handler.evaluate(context);
  }
}

class IfNodeHandler implements ControlNodeHandler {
  readonly nodeTypes = ["if"] as const;

  evaluate({ node, snapshot }: ControlNodeContext): ControlNodeOutcome {
    const result = evaluateWorkflowExpression(String(node.config.expression ?? "false"), snapshot);
    return { type: "route", outlet: result ? "true" : "false", output: { result } };
  }
}

class ParallelNodeHandler implements ControlNodeHandler {
  readonly nodeTypes = ["parallel"] as const;

  evaluate({ node, snapshot }: ControlNodeContext): ControlNodeOutcome {
    const edges = snapshot.workflow.edges.filter((edge) => edge.from === node.id);
    const branches = edges.map((edge) => ({
      branchId: edge.outlet && edge.outlet !== "default" ? edge.outlet : edge.id,
      edgeId: edge.id,
      targetNodeId: edge.to
    }));
    return {
      type: "fork",
      joinId: String(node.config.joinId ?? ""),
      branches,
      maxConcurrency: Number(node.config.maxConcurrency ?? branches.length),
      failPolicy: String(node.config.failPolicy ?? "failFast")
    };
  }
}

class JoinNodeHandler implements ControlNodeHandler {
  readonly nodeTypes = ["join"] as const;

  evaluate({ node, scope, arrivals = [] }: ControlNodeContext): ControlNodeOutcome {
    if (!scope || scope.kind !== "parallel" || scope.joinNodeId !== node.id) return { type: "release", waitFor: "all" };
    const expected = scope.branchIds?.length ?? 0;
    const allArrived = (scope.branchIds ?? []).every((branchId) => arrivals.some((arrival) => arrival.branchId === branchId));
    const waitFor = String(node.config.waitFor ?? "all") as "all" | "any";
    if (waitFor === "any") {
      const winner = arrivals.find((arrival) => arrival.status === "succeeded");
      if (winner) return { type: "release", waitFor, winnerBranchId: winner.branchId };
      if (allArrived) return { type: "fail", code: "JOIN_ANY_NO_SUCCESS", message: "All parallel branches completed without a successful result." };
    } else if (allArrived) {
      return { type: "release", waitFor };
    }
    return { type: "wait", reason: "barrier", arrived: arrivals.length, expected };
  }
}

class LoopNodeHandler implements ControlNodeHandler {
  readonly nodeTypes = ["loop"] as const;

  evaluate({ node, scope, snapshot }: ControlNodeContext): ControlNodeOutcome {
    const iteration = scope?.kind === "loop" ? scope.iteration ?? 0 : 0;
    const maxIterations = Number(node.config.maxIterations ?? 1);
    const shouldLoop = evaluateWorkflowExpression(String(node.config.condition ?? "false"), snapshot);
    if (shouldLoop && iteration >= maxIterations && String(node.config.onLimit ?? "fail") !== "done") {
      return { type: "fail", code: "LOOP_LIMIT_EXCEEDED", message: `Loop ${node.id} exceeded ${maxIterations} iterations.` };
    }
    if (shouldLoop && iteration < maxIterations) {
      const edge = snapshot.workflow.edges.find((item) => item.from === node.id && item.outlet === "loop");
      if (!edge) return { type: "fail", code: "LOOP_OUTLET_MISSING", message: `${node.id} requires a loop outlet.` };
      return { type: "iterate", iteration: iteration + 1, maxIterations, edgeId: edge.id, targetNodeId: edge.to };
    }
    const edge = snapshot.workflow.edges.find((item) => item.from === node.id && item.outlet === "done");
    if (!edge) return { type: "fail", code: "LOOP_OUTLET_MISSING", message: `${node.id} requires a done outlet.` };
    return { type: "exit_loop", iteration, maxIterations, limitReached: shouldLoop && iteration >= maxIterations, edgeId: edge.id, targetNodeId: edge.to };
  }
}

export function createDefaultControlNodeHandlers(): ControlNodeHandlerPort {
  return new ControlNodeHandlerRegistry([
    new IfNodeHandler(),
    new ParallelNodeHandler(),
    new JoinNodeHandler(),
    new LoopNodeHandler()
  ]);
}
