import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDefaultNodeDefinitions } from "@any-harness/node-schema";
import { NodeExecutorRegistry } from "@any-harness/execution-engine";
import { createHarness, type HarnessClient } from "@any-harness/sdk";
import { DeterministicIdGenerator, FakeClock, MemoryExecutionStore, MemoryWorkflowRepository } from "@any-harness/testing";
import { ProjectWorkspaceService } from "./project-workspace-service";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "any-harness-project-"));
  roots.push(root);
  const clock = new FakeClock();
  const client = createHarness({
    workflowRepository: new MemoryWorkflowRepository(), executionStore: new MemoryExecutionStore(),
    nodeDefinitions: createDefaultNodeDefinitions(), nodeExecutors: new NodeExecutorRegistry(),
    expressionEvaluator: { evaluate: () => null }, clock, idGenerator: new DeterministicIdGenerator("project"),
    workspaceRoot: () => root, wakeScheduler: { schedule: () => undefined },
  });
  const service = new ProjectWorkspaceService(client.workflows, () => path.join(root, "projects-v1.json"));
  return { root, client, service };
}

describe("ProjectWorkspaceService", () => {
  it("creates a project, draft and schema-v1 workflow file", async () => {
    const { root, client, service } = await fixture();
    await service.initialize(root);
    const [project] = await service.listProjects();
    expect(project.workflowIds).toHaveLength(1);
    const files = await readdir(path.join(root, "workflows"));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/\.workflow\.json$/);
    const document = JSON.parse(await readFile(path.join(root, "workflows", files[0]), "utf8"));
    expect(document).toMatchObject({ schemaVersion: 1, definition: { id: project.workflowIds[0] } });
    await client.close();
  });

  it("persists renames atomically to a new canonical file name", async () => {
    const { root, client, service } = await fixture();
    await service.initialize(root);
    const [workflow] = await client.workflows.list();
    await client.workflows.rename({ workflowId: workflow.id, expectedRevision: workflow.revision, name: "Release Plan" });
    const saved = await service.persistWorkflow(workflow.id);
    expect(path.basename(saved.filePath ?? "")).toBe("Release Plan.workflow.json");
    expect(await readdir(path.join(root, "workflows"))).toEqual(["Release Plan.workflow.json"]);
    await client.close();
  });

  it("deletes only the owned workflow file and repository record", async () => {
    const { root, client, service } = await fixture();
    await service.initialize(root);
    const [workflow] = await client.workflows.list();
    await service.deleteWorkflow(workflow.id);
    expect(await client.workflows.list()).toEqual([]);
    expect(await readdir(path.join(root, "workflows"))).toEqual([]);
    await client.close();
  });
});

void (undefined as HarnessClient | undefined);
