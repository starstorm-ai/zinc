import type { NodeKind } from "@any-harness/node-schema";
import type { NodeExecutionContext, NodeExecutor, NodeOutcome } from "@any-harness/execution-engine";

export interface ControlledInvocation {
  readonly context: NodeExecutionContext;
  complete(outcome: NodeOutcome): void;
  fail(error: unknown): void;
}

export class ControllableExecutor implements NodeExecutor {
  private readonly invocations: ControlledInvocation[] = [];
  private readonly waiters: Array<(invocation: ControlledInvocation) => void> = [];

  constructor(readonly nodeKinds: readonly NodeKind[]) {}

  execute(context: NodeExecutionContext): Promise<NodeOutcome> {
    return new Promise<NodeOutcome>((resolve, reject) => {
      const { emit, ...serializableContext } = context;
      const invocation: ControlledInvocation = {
        context: { ...structuredClone(serializableContext), emit },
        complete: resolve,
        fail: reject,
      };
      const waiter = this.waiters.shift();
      if (waiter) waiter(invocation);
      else this.invocations.push(invocation);
    });
  }

  nextInvocation(): Promise<ControlledInvocation> {
    const invocation = this.invocations.shift();
    if (invocation) return Promise.resolve(invocation);
    return new Promise((resolve) => this.waiters.push(resolve));
  }
}

export class DeterministicExecutor implements NodeExecutor {
  constructor(
    readonly nodeKinds: readonly NodeKind[],
    private readonly outcome: NodeOutcome | ((context: NodeExecutionContext) => NodeOutcome | Promise<NodeOutcome>),
  ) {}

  execute(context: NodeExecutionContext): Promise<NodeOutcome> {
    return Promise.resolve(typeof this.outcome === "function" ? this.outcome(context) : structuredClone(this.outcome));
  }
}
