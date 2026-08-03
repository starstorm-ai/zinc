import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { replacementPlan, type ExecutionSnapshot } from "@any-harness/execution-engine";
import { documentFromEditableGraph, type WorkflowRecord } from "@any-harness/workflow";
import { FakeClock, workflowGraph } from "@any-harness/testing";
import { SqliteDatabase } from "./database";
import { SqliteExecutionStore } from "./execution-store";
import { SqliteWorkflowRepository } from "./workflow-repository";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

describe("SQLite adapters", () => {
  it("persists workflows and enforces aggregate revisions", async () => {
    const { database, reopen } = await databaseFixture();
    const repository = new SqliteWorkflowRepository(database);
    const original = workflowRecord(1);
    await repository.save(original);
    await repository.save(workflowRecord(2), 1);
    await expect(repository.save({ ...workflowRecord(2), status: "archived" }, 1)).rejects.toMatchObject({ code: "WORKFLOW_REVISION_CONFLICT" });
    expect((await repository.get(original.id))?.revision).toBe(2);

    const reopened = await reopen();
    expect((await new SqliteWorkflowRepository(reopened).get(original.id))?.document.definition.name).toBe("SQLite workflow");
    await reopened.close();
  });

  it("commits one immutable execution aggregate atomically", async () => {
    const { database } = await databaseFixture();
    const store = new SqliteExecutionStore(database);
    const before = executionSnapshot(0);
    await store.create(before);
    const next = executionSnapshot(1);
    next.run.status = "running";
    await expect(store.commit(replacementPlan(before, next))).resolves.toEqual({ revision: 1 });
    await expect(store.commit(replacementPlan(before, executionSnapshot(1)))).rejects.toMatchObject({ code: "EXECUTION_REVISION_CONFLICT" });
    expect((await store.load(before.run.id)).run).toMatchObject({ revision: 1, status: "running" });
    await database.close();
  });
});

async function databaseFixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "any-harness-sqlite-"));
  temporaryDirectories.push(directory);
  const options = {
    filePath: path.join(directory, "harness.sqlite"),
    wasmPath: path.join(process.cwd(), "node_modules", "sql.js", "dist", "sql-wasm.wasm"),
  };
  const database = new SqliteDatabase(options);
  await database.open();
  return {
    database,
    reopen: async () => {
      await database.close();
      const reopened = new SqliteDatabase(options);
      await reopened.open();
      return reopened;
    },
  };
}

function workflowRecord(revision: number): WorkflowRecord {
  const clock = new FakeClock();
  const graph = workflowGraph({ id: "wf-sqlite", name: "SQLite workflow", nodes: [], edges: [] });
  return {
    id: graph.id,
    revision,
    status: "draft",
    document: documentFromEditableGraph(graph, {
      revision,
      createdAt: clock.now(),
      updatedAt: clock.now(),
    }),
    createdAt: clock.now(),
    updatedAt: clock.now(),
  };
}

function executionSnapshot(revision: number): ExecutionSnapshot {
  return {
    run: {
      id: "run-sqlite",
      revision,
      workflowId: "wf-sqlite",
      workflowVersionId: "wfv-sqlite",
      startNodeId: "start",
      status: "created",
      initialInput: {},
      workspaceRoot: "/workspace",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    workflow: {
      schemaVersion: 1,
      revision: 1,
      id: "wf-sqlite",
      name: "SQLite workflow",
      description: "",
      nodes: [],
      edges: [],
      settings: { maxConcurrency: 1, defaultTimeoutMs: 1_000, workspaceMode: "shared" },
      requiredCapabilities: [],
      contentHash: "wf-test",
    },
    nodeSummaries: [],
    events: [],
    attempts: [],
    tokens: [],
    scopes: [],
    joinArrivals: [],
    packets: [],
    stateSnapshots: [],
    stateUpdates: [],
  };
}
