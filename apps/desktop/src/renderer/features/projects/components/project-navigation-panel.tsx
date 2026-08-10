import React, { useEffect, useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  MessageBar,
  MessageBarBody,
  NavCategory,
  NavCategoryItem,
  NavSectionHeader,
  NavSubItem,
  NavSubItemGroup,
  SplitNavItem,
  Text,
  Tooltip
} from "@fluentui/react-components";
import {
  Delete20Regular,
  Dismiss16Regular,
  DocumentAdd20Regular,
  DocumentFlowchart20Regular,
  Folder20Regular,
  FolderAdd20Regular,
  FolderOpen20Regular
} from "@fluentui/react-icons";
import type { WorkflowRecord } from "@any-harness/workflow";
import type { ProjectRecord } from "../../../../shared/contracts/project.contract";
import { NavigationPanel } from "../../../components/ui";
import "./project-navigation-panel.css";

export interface ProjectNavigationPanelProps {
  projects: ProjectRecord[];
  workflows: WorkflowRecord[];
  selectedProjectId: string;
  selectedWorkflowId: string;
  onAddProject: () => void;
  onSelectProject: (project: ProjectRecord) => void;
  onSelectWorkflow: (workflow: WorkflowRecord) => void;
  onCreateWorkflow: (projectId: string) => void;
  onChooseWorkflow: (project: ProjectRecord) => void;
  onRemoveProject: (projectId: string) => void;
  onDeleteWorkflow: (workflowId: string) => void;
}

export function ProjectNavigationPanel({
  projects,
  workflows,
  selectedProjectId,
  selectedWorkflowId,
  onAddProject,
  onSelectProject,
  onSelectWorkflow,
  onCreateWorkflow,
  onChooseWorkflow,
  onRemoveProject,
  onDeleteWorkflow
}: ProjectNavigationPanelProps) {
  const [openProjects, setOpenProjects] = useState<string[]>(() => projects.map((project) => project.id));
  const [workflowProjectId, setWorkflowProjectId] = useState("");
  const [projectToRemove, setProjectToRemove] = useState<ProjectRecord>();
  const workflowProject = projects.find((project) => project.id === workflowProjectId);

  useEffect(() => {
    setOpenProjects((current) => [...new Set([...current, ...projects.map((project) => project.id)])]);
  }, [projects]);

  return (
    <>
      <NavigationPanel
        className="projectNavigationPanel"
        ariaLabel="Projects and workflows"
        title="Projects"
        description="Workflows saved with your code"
        headerAction={(
          <Tooltip content="Add project folder" relationship="label">
            <Button appearance="subtle" size="small" icon={<FolderAdd20Regular />} onClick={onAddProject} aria-label="Add project folder" />
          </Tooltip>
        )}
        selectedValue={selectedWorkflowId}
        selectedCategoryValue={selectedProjectId}
        openCategories={openProjects}
        onCategoryToggle={(projectId) => {
          setOpenProjects((current) => current.includes(projectId)
            ? current.filter((item) => item !== projectId)
            : [...current, projectId]);
        }}
        onItemSelect={(value) => {
          if (value.startsWith("new:")) setWorkflowProjectId(value.slice(4));
        }}
        footer={(
          <>
            <DocumentFlowchart20Regular />
            <Text size={200} truncate>
              {workflows.length} workflow{workflows.length === 1 ? "" : "s"}
            </Text>
          </>
        )}
      >
      <NavSectionHeader>Workspace</NavSectionHeader>
      {projects.map((project) => (
        <NavCategory key={project.id} value={project.id}>
          <div className="projectCategoryHeader">
            <NavCategoryItem icon={<Folder20Regular />} title={project.path} onClick={() => onSelectProject(project)}>
              {project.name}
            </NavCategoryItem>
            <Tooltip content="Remove folder from workspace" relationship="label">
              <Button
                appearance="subtle"
                size="small"
                className="projectRemoveButton"
                icon={<Dismiss16Regular />}
                aria-label={`Remove ${project.name} from workspace`}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setProjectToRemove(project);
                }}
              />
            </Tooltip>
          </div>
          <NavSubItemGroup>
            {project.workflowIds.map((workflowId) => {
              const workflow = workflows.find((item) => item.id === workflowId);
              if (!workflow) return null;
              return (
                <SplitNavItem
                  key={workflow.id}
                  navItem={{
                    value: workflow.id,
                    onClick: () => onSelectWorkflow(workflow),
                    children: workflow.document.definition.name
                  }}
                  actionButton={{
                    icon: <Dismiss16Regular />,
                    "aria-label": `Delete ${workflow.document.definition.name}`,
                    onClick: () => onDeleteWorkflow(workflow.id)
                  }}
                  actionButtonTooltip={{ content: "Delete workflow", relationship: "label" }}
                />
              );
            })}
            <NavSubItem value={`new:${project.id}`}>+ New workflow</NavSubItem>
          </NavSubItemGroup>
        </NavCategory>
      ))}
      {!projects.length && (
        <div className="projectNavigationEmpty">
          <DocumentFlowchart20Regular />
          <Text>No projects yet</Text>
          <Button appearance="primary" icon={<FolderAdd20Regular />} onClick={onAddProject}>Add project</Button>
        </div>
      )}
      {projects.flatMap((project) => project.issues).slice(0, 3).map((issue) => (
        <MessageBar key={issue} intent="warning" layout="multiline">
          <MessageBarBody>{issue}</MessageBarBody>
        </MessageBar>
      ))}
      </NavigationPanel>

      <Dialog open={Boolean(workflowProject)} onOpenChange={(_event, data) => !data.open && setWorkflowProjectId("")}>
        <DialogSurface className="workflowChoiceDialog">
          <DialogBody>
            <DialogTitle>Add workflow</DialogTitle>
            <DialogContent className="workflowChoiceContent">
              <Text>Select an existing workflow file, or start a blank workflow in <strong>{workflowProject?.name}</strong>.</Text>
              <div className="workflowChoiceOptions">
                <Button
                  appearance="outline"
                  className="workflowChoiceOption"
                  icon={<FolderOpen20Regular />}
                  onClick={() => {
                    if (!workflowProject) return;
                    setWorkflowProjectId("");
                    onChooseWorkflow(workflowProject);
                  }}
                >
                  <span><strong>Choose existing workflow</strong><small>Browse to a .workflow.json file</small></span>
                </Button>
                <Button
                  appearance="outline"
                  className="workflowChoiceOption"
                  icon={<DocumentAdd20Regular />}
                  onClick={() => {
                    if (!workflowProject) return;
                    setWorkflowProjectId("");
                    onCreateWorkflow(workflowProject.id);
                  }}
                >
                  <span><strong>Create new workflow</strong><small>Create a blank workflow in this folder</small></span>
                </Button>
              </div>
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setWorkflowProjectId("")}>Cancel</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      <Dialog open={Boolean(projectToRemove)} onOpenChange={(_event, data) => !data.open && setProjectToRemove(undefined)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Remove folder?</DialogTitle>
            <DialogContent>
              Remove <strong>{projectToRemove?.name}</strong> from this workspace? The folder and its workflow files will stay on disk.
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setProjectToRemove(undefined)}>Cancel</Button>
              <Button
                appearance="primary"
                className="projectRemoveConfirm"
                icon={<Delete20Regular />}
                onClick={() => {
                  if (!projectToRemove) return;
                  const projectId = projectToRemove.id;
                  setProjectToRemove(undefined);
                  onRemoveProject(projectId);
                }}
              >
                Remove from workspace
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  );
}
