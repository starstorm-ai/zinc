import { afterEach, describe, expect, it } from "vitest";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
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

  it("imports an external workflow and continues saving to its original path", async () => {
    const { root, client, service } = await fixture();
    await service.initialize(root);
    const [project] = await service.listProjects();
    const [generatedFile] = await readdir(path.join(root, "workflows"));
    const document = JSON.parse(await readFile(path.join(root, "workflows", generatedFile), "utf8"));
    document.definition.id = "workflow-external";
    document.definition.name = "External workflow";
    const externalDirectory = path.join(root, "shared-workflows");
    const externalPath = path.join(externalDirectory, "External.workflow.json");
    await mkdir(externalDirectory);
    await writeFile(externalPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");

    const imported = await service.importWorkflow(project.id, externalPath);
    expect((await service.listProjects())[0].workflowIds).toContain(imported.id);
    const renamed = await client.workflows.rename({
      workflowId: imported.id,
      expectedRevision: imported.revision,
      name: "Edited externally"
    });
    const saved = await service.persistWorkflow(renamed.id);

    expect(saved.filePath).toBe(externalPath);
    expect(JSON.parse(await readFile(externalPath, "utf8"))).toMatchObject({
      definition: { id: imported.id, name: "Edited externally" }
    });
    await client.close();
  });

  it("removes a project from the workspace without deleting its folder or workflow files", async () => {
    const { root, client, service } = await fixture();
    await service.initialize(root);
    const [project] = await service.listProjects();
    const [workflowFile] = await readdir(path.join(root, "workflows"));
    const workflowPath = path.join(root, "workflows", workflowFile);

    await service.removeProject(project.id);

    expect(await service.listProjects()).toEqual([]);
    expect(await client.workflows.list()).toEqual([]);
    await expect(access(root)).resolves.toBeUndefined();
    await expect(access(workflowPath)).resolves.toBeUndefined();
    await service.initialize(root);
    expect(await service.listProjects()).toEqual([]);
    await client.close();
  });
});

void (undefined as HarnessClient | undefined);
