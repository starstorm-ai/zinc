import React, { useEffect, useState } from "react";
import {
  Button,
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
  Dismiss16Regular,
  DocumentFlowchart20Regular,
  Folder20Regular,
  FolderAdd20Regular
} from "@fluentui/react-icons";
import type { WorkflowRecord } from "@any-harness/workflow";
import type { ProjectRecord } from "../../../shared/project";
import { NavigationPanel } from "../../shared-ui";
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
  onDeleteWorkflow
}: ProjectNavigationPanelProps) {
  const [openProjects, setOpenProjects] = useState<string[]>(() => projects.map((project) => project.id));

  useEffect(() => {
    setOpenProjects((current) => [...new Set([...current, ...projects.map((project) => project.id)])]);
  }, [projects]);

  return (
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
        if (value.startsWith("new:")) onCreateWorkflow(value.slice(4));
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
          <NavCategoryItem icon={<Folder20Regular />} title={project.path} onClick={() => onSelectProject(project)}>
            {project.name}
          </NavCategoryItem>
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
  );
}
