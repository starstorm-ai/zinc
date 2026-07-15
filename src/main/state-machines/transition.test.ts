import { describe, expect, it } from "vitest";
import { transitionExecution, transitionNode, transitionRun, transitionScope } from "./transition";

describe("state transitions", () => {
  it("moves a run through the happy path", () => {
    expect(transitionRun("created", "PREPARE")).toMatchObject({ ok: true, state: "preparing" });
    expect(transitionRun("preparing", "START")).toMatchObject({ ok: true, state: "running" });
    expect(transitionRun("running", "COMPLETE")).toMatchObject({ ok: true, state: "succeeded" });
  });

  it("rejects terminal run transitions", () => {
    expect(transitionRun("succeeded", "CANCEL")).toMatchObject({ ok: false });
  });

  it("supports approval waiting for nodes", () => {
    expect(transitionNode("running", "WAIT")).toMatchObject({ ok: true, state: "waiting" });
    expect(transitionNode("waiting", "RESOLVE_WAIT")).toMatchObject({ ok: true, state: "running" });
  });

  it("moves an execution through waiting and cancellation paths", () => {
    expect(transitionExecution("pending", "ACTIVATE")).toMatchObject({ ok: true, state: "ready" });
    expect(transitionExecution("ready", "START")).toMatchObject({ ok: true, state: "running" });
    expect(transitionExecution("running", "WAIT")).toMatchObject({ ok: true, state: "waiting" });
    expect(transitionExecution("waiting", "WAKE")).toMatchObject({ ok: true, state: "ready" });
    expect(transitionExecution("waiting", "CANCEL")).toMatchObject({ ok: true, state: "canceling" });
    expect(transitionExecution("canceling", "CANCELED")).toMatchObject({ ok: true, state: "canceled" });
  });

  it("closes control scopes without allowing terminal rewrites", () => {
    expect(transitionScope("open", "CLOSE")).toMatchObject({ ok: true, state: "closing" });
    expect(transitionScope("closing", "COMPLETE")).toMatchObject({ ok: true, state: "completed" });
    expect(transitionScope("completed", "FAIL")).toMatchObject({ ok: false });
  });
});
