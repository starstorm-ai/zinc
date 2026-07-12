import { describe, expect, it } from "vitest";
import { transitionNode, transitionRun } from "./transition";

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
});
