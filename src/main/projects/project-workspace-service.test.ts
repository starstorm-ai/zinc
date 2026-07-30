import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkflowDsl } from "../../shared/types";
import { createMemoryStore } from "../testing/runtime-fixtures";
import { WorkflowService } from "../workflows/workflow-service";
import { ProjectWorkspaceService } from "./project-workspace-service";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    fsp.rm(directory, { recursive: true, force: true })
  ));
});

describe("ProjectWorkspaceService", () => {
  it("keeps project metadata in app data and writes only DSL to .workflow files", async () => {
    const root = await temporaryDirectory();
    const projectPath = path.join(root, "Demo project");
    await fsp.mkdir(projectPath);
    const workflows = new WorkflowService(createMemoryStore());
    const projects = new ProjectWorkspaceService(workflows, () => path.join(root, "app-data", "projects.json"));

    const project = await projects.addProject(projectPath);
    const workflow = await projects.createWorkflow(project.id, { name: "Plan release" });
    const workflowPath = path.join(projectPath, "workflows", "Plan release.workflow");
    const file = JSON.parse(await fsp.readFile(workflowPath, "utf8")) as WorkflowDsl & Record<string, unknown>;
    const registry = JSON.parse(await fsp.readFile(path.join(root, "app-data", "projects.json"), "utf8")) as {
      projects: Array<{ path: string }>;
    };

    expect(workflow.filePath).toBe(workflowPath);
    expect(file).toMatchObject({ schemaVersion: "0.3", id: workflow.id, name: "Plan release" });
    expect(file).not.toHaveProperty("projectId");
    expect(file).not.toHaveProperty("filePath");
    expect(registry.projects).toEqual([expect.objectContaining({ path: projectPath })]);
  });

  it("persists invalid drafts but rejects them when a run snapshot is requested", async () => {
    const root = await temporaryDirectory();
    const projectPath = path.join(root, "Invalid draft");
    await fsp.mkdir(projectPath);
    const workflows = new WorkflowService(createMemoryStore());
    const projects = new ProjectWorkspaceService(workflows, () => path.join(root, "projects.json"));
    const project = await projects.addProject(projectPath);
    const workflow = await projects.createWorkflow(project.id, { name: "Needs work" });
    const graph = structuredClone(workflow.draftGraphJson);
    graph.edges.push({ id: "invalid-edge", from: "agent", to: "agent", outlet: "default" });

    await workflows.updateDraft(workflow.id, graph);
    await projects.persistWorkflow(workflow.id);

    const workflowPath = path.join(projectPath, "workflows", "Needs work.workflow");
    const file = JSON.parse(await fsp.readFile(workflowPath, "utf8")) as WorkflowDsl;
    expect(file.edges).toEqual([expect.objectContaining({ id: "invalid-edge" })]);
    await expect(workflows.getRunnableVersion(workflow.id)).rejects.toThrow("WORKFLOW_INVALID");
  });

  it("loads every .workflow file when a project is refreshed", async () => {
    const root = await temporaryDirectory();
    const projectPath = path.join(root, "Loaded project");
    await fsp.mkdir(projectPath);
    const workflows = new WorkflowService(createMemoryStore());
    const projects = new ProjectWorkspaceService(workflows, () => path.join(root, "projects.json"));
    const project = await projects.addProject(projectPath);
    const first = await projects.createWorkflow(project.id, { name: "First" });
    const second = await projects.createWorkflow(project.id, { name: "Second" });

    const refreshed = await projects.refreshProject(project.id);

    expect(refreshed.workflowIds).toEqual(expect.arrayContaining([first.id, second.id]));
    expect(refreshed.issues).toEqual([]);
  });
});

async function temporaryDirectory() {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), "any-harness-projects-"));
  temporaryDirectories.push(directory);
  return directory;
}
