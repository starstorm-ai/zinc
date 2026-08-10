import fsp from "node:fs/promises";
import path from "node:path";
import type { WorkflowDocument, WorkflowRecord } from "@any-harness/workflow";
import type { WorkflowApi } from "@any-harness/sdk/api";
import { createId, nowIso } from "@any-harness/platform-node";
import type { ProjectRecord } from "../../shared/contracts/project.contract";

type StoredProject = Omit<ProjectRecord, "workflowIds" | "issues"> & { workflowPaths?: string[] };
type ProjectRegistry = { projects: StoredProject[]; initialized?: boolean };

export class ProjectWorkspaceService {
  private operationQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly workflows: WorkflowApi,
    private readonly registryPath: () => string
  ) {}

  async initialize(defaultProjectPath: string) {
    let registry = await this.readRegistry();
    if (!registry.initialized && !registry.projects.length) {
      await this.addProject(defaultProjectPath);
      registry = await this.readRegistry();
    }

    const firstProject = registry.projects[0];
    const unassigned = (await this.workflows.list()).filter((workflow) => !workflow.projectId);
    if (firstProject) {
      for (const workflow of unassigned) await this.persistWorkflow(workflow.id, firstProject.id);
    }

    const projects = await this.listProjects();
    if (firstProject && !projects.some((project) => project.workflowIds.length)) {
      await this.createWorkflow(firstProject.id);
    }
    return this.listProjects();
  }

  async listProjects() {
    const registry = await this.readRegistry();
    return Promise.all(registry.projects.map((project) => this.refreshProject(project.id)));
  }

  async addProject(projectPath: string) {
    const resolvedPath = path.resolve(projectPath);
    const stat = await fsp.stat(resolvedPath);
    if (!stat.isDirectory()) throw new Error(`Project path is not a directory: ${resolvedPath}`);
    const registry = await this.readRegistry();
    const existing = registry.projects.find((project) => samePath(project.path, resolvedPath));
    if (existing) return this.refreshProject(existing.id);
    const now = nowIso();
    const project: StoredProject = {
      id: createId("project"),
      name: path.basename(resolvedPath) || resolvedPath,
      path: resolvedPath,
      createdAt: now,
      updatedAt: now,
      workflowPaths: []
    };
    registry.projects.push(project);
    registry.initialized = true;
    await this.writeRegistry(registry);
    await fsp.mkdir(this.workflowsDirectory(project), { recursive: true });
    return this.refreshProject(project.id);
  }

  async refreshProject(projectId: string): Promise<ProjectRecord> {
    const project = await this.requireProject(projectId);
    const workflowsDirectory = this.workflowsDirectory(project);
    await fsp.mkdir(workflowsDirectory, { recursive: true });
    const entries = (await fsp.readdir(workflowsDirectory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".workflow.json"))
      .sort((left, right) => left.name.localeCompare(right.name));
    const filePaths = uniquePaths([
      ...entries.map((entry) => path.join(workflowsDirectory, entry.name)),
      ...(project.workflowPaths ?? []).map((filePath) => path.resolve(filePath))
    ]);
    const workflowIds: string[] = [];
    const issues: string[] = [];
    for (const filePath of filePaths) {
      try {
        const file = JSON.parse(await fsp.readFile(filePath, "utf8")) as WorkflowDocument;
        const workflow = await this.workflows.importProjectDocument({ projectId: project.id, filePath, document: file });
        if (!workflowIds.includes(workflow.id)) workflowIds.push(workflow.id);
      } catch (error) {
        issues.push(`${path.basename(filePath)}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return {
      id: project.id,
      name: project.name,
      path: project.path,
      workflowIds,
      issues,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt
    };
  }

  async importWorkflow(projectId: string, workflowPath: string) {
    const resolvedPath = path.resolve(workflowPath);
    if (!resolvedPath.toLowerCase().endsWith(".workflow.json")) {
      throw new Error("Choose a .workflow.json file.");
    }
    const stat = await fsp.stat(resolvedPath);
    if (!stat.isFile()) throw new Error(`Workflow path is not a file: ${resolvedPath}`);
    const project = await this.requireProject(projectId);
    const document = JSON.parse(await fsp.readFile(resolvedPath, "utf8")) as WorkflowDocument;
    const workflow = await this.workflows.importProjectDocument({ projectId, filePath: resolvedPath, document });
    const registry = await this.readRegistry();
    const storedProject = registry.projects.find((item) => item.id === project.id);
    if (!storedProject) throw new Error(`Project not found: ${projectId}`);
    storedProject.workflowPaths = uniquePaths([...(storedProject.workflowPaths ?? []), resolvedPath]);
    storedProject.updatedAt = nowIso();
    registry.initialized = true;
    await this.writeRegistry(registry);
    return workflow;
  }

  async removeProject(projectId: string) {
    const registry = await this.readRegistry();
    const project = registry.projects.find((item) => item.id === projectId);
    if (!project) throw new Error(`Project not found: ${projectId}`);
    const projectWorkflows = (await this.workflows.list({ includeArchived: true }))
      .filter((workflow) => workflow.projectId === projectId);
    for (const workflow of projectWorkflows) await this.workflows.delete({ workflowId: workflow.id });
    registry.projects = registry.projects.filter((item) => item.id !== projectId);
    registry.initialized = true;
    await this.writeRegistry(registry);
  }

  async createWorkflow(projectId: string, input: { name?: string; description?: string } = {}) {
    const project = await this.requireProject(projectId);
    const existing = await this.refreshProject(projectId);
    const workflows = await this.workflows.list();
    const existingNames = new Set(
      workflows.filter((workflow) => existing.workflowIds.includes(workflow.id)).map((workflow) => workflow.document.definition.name)
    );
    const name = input.name?.trim() || uniqueWorkflowName(existingNames);
    const workflow = await this.workflows.create({
      name,
      description: input.description,
      projectId: project.id
    });
    return this.persistWorkflow(workflow.id, project.id);
  }

  async persistWorkflow(workflowId: string, projectId?: string): Promise<WorkflowRecord> {
    return this.enqueue(async () => {
      const workflow = await this.workflows.get({ workflowId });
      const ownerId = projectId ?? workflow.projectId;
      if (!ownerId) throw new Error("Choose a project before saving this workflow.");
      const project = await this.requireProject(ownerId);
      const workflowsDirectory = this.workflowsDirectory(project);
      await fsp.mkdir(workflowsDirectory, { recursive: true });
      const filePath = workflow.filePath && !samePath(path.dirname(workflow.filePath), workflowsDirectory)
        ? workflow.filePath
        : await this.availableWorkflowPath(workflowsDirectory, workflow);
      const dsl = await this.workflows.export({ workflowId: workflow.id });
      await writeJsonAtomic(filePath, dsl);
      const previousPath = workflow.filePath;
      const saved = await this.workflows.assignProjectFile({ workflowId: workflow.id, projectId: project.id, filePath });
      if (
        previousPath &&
        !samePath(previousPath, filePath) &&
        samePath(path.dirname(previousPath), workflowsDirectory)
      ) {
        await fsp.unlink(previousPath).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
      return saved;
    });
  }

  async deleteWorkflow(workflowId: string) {
    const workflow = await this.workflows.get({ workflowId });
    if (workflow.filePath && workflow.projectId) {
      const project = await this.requireProject(workflow.projectId);
      if (samePath(path.dirname(workflow.filePath), this.workflowsDirectory(project))) {
        await fsp.unlink(workflow.filePath).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
      const registry = await this.readRegistry();
      const storedProject = registry.projects.find((item) => item.id === workflow.projectId);
      if (storedProject?.workflowPaths?.some((filePath) => samePath(filePath, workflow.filePath!))) {
        storedProject.workflowPaths = storedProject.workflowPaths.filter((filePath) => !samePath(filePath, workflow.filePath!));
        storedProject.updatedAt = nowIso();
        await this.writeRegistry(registry);
      }
    }
    await this.workflows.delete({ workflowId });
  }

  private async availableWorkflowPath(directory: string, workflow: WorkflowRecord) {
    const baseName = safeWorkflowFileName(workflow.document.definition.name);
    const preferredPath = path.join(directory, `${baseName}.workflow.json`);
    if (workflow.filePath && samePath(workflow.filePath, preferredPath)) return preferredPath;
    if (await fileBelongsToWorkflow(preferredPath, workflow.id)) return preferredPath;
    if (!(await fileExists(preferredPath))) return preferredPath;
    return path.join(directory, `${baseName}-${workflow.id.slice(-6)}.workflow.json`);
  }

  private async requireProject(projectId: string) {
    const registry = await this.readRegistry();
    const project = registry.projects.find((item) => item.id === projectId);
    if (!project) throw new Error(`Project not found: ${projectId}`);
    return project;
  }

  private workflowsDirectory(project: Pick<ProjectRecord, "path">) {
    return path.join(project.path, "workflows");
  }

  private async readRegistry(): Promise<ProjectRegistry> {
    try {
      const parsed = JSON.parse(await fsp.readFile(this.registryPath(), "utf8")) as ProjectRegistry;
      return { projects: Array.isArray(parsed.projects) ? parsed.projects : [], initialized: parsed.initialized };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { projects: [] };
      throw error;
    }
  }

  private async writeRegistry(registry: ProjectRegistry) {
    await fsp.mkdir(path.dirname(this.registryPath()), { recursive: true });
    await writeJsonAtomic(this.registryPath(), registry);
  }

  private enqueue<T>(operation: () => Promise<T>) {
    const queued = this.operationQueue.then(operation);
    this.operationQueue = queued.then(() => undefined, () => undefined);
    return queued;
  }
}

function uniqueWorkflowName(existingNames: Set<string>) {
  if (!existingNames.has("New workflow")) return "New workflow";
  let index = 2;
  while (existingNames.has(`New workflow ${index}`)) index += 1;
  return `New workflow ${index}`;
}

function safeWorkflowFileName(name: string) {
  return name
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "-")
    .replace(/[.\s]+$/g, "")
    .slice(0, 120) || "Untitled workflow";
}

async function fileBelongsToWorkflow(filePath: string, workflowId: string) {
  try {
    const file = JSON.parse(await fsp.readFile(filePath, "utf8")) as { definition?: { id?: unknown } };
    return String(file.definition?.id ?? "") === workflowId;
  } catch {
    return false;
  }
}

async function fileExists(filePath: string) {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function writeJsonAtomic(filePath: string, value: unknown) {
  const temporaryPath = `${filePath}.tmp-${process.pid}-${Date.now().toString(36)}`;
  await fsp.writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  try {
    await fsp.rename(temporaryPath, filePath);
  } catch (error) {
    await fsp.unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

function samePath(left: string, right: string) {
  const normalize = (value: string) => {
    const resolved = path.resolve(value);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  return normalize(left) === normalize(right);
}

function uniquePaths(paths: string[]) {
  return paths.filter((filePath, index) => paths.findIndex((candidate) => samePath(candidate, filePath)) === index);
}
