import React from "react";
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Tab,
  TabList,
  Text
} from "@fluentui/react-components";
import { Code20Regular, Settings20Regular } from "@fluentui/react-icons";

export function InspectorTabs({
  advanced,
  onAdvancedChange,
  ariaLabel = "Inspector view"
}: {
  advanced: boolean;
  onAdvancedChange: (advanced: boolean) => void;
  ariaLabel?: string;
}) {
  return (
    <TabList
      className="modeSwitch"
      aria-label={ariaLabel}
      appearance="subtle"
      size="small"
      selectedValue={advanced ? "advanced" : "properties"}
      onTabSelect={(_event, data) => onAdvancedChange(data.value === "advanced")}
    >
      <Tab icon={<Settings20Regular />} value="properties">Properties</Tab>
      <Tab icon={<Code20Regular />} value="advanced">Advanced</Tab>
    </TabList>
  );
}

export function InspectorSection({
  title,
  description,
  children
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <Accordion className="inspectorSection" collapsible defaultOpenItems={["content"]}>
      <AccordionItem value="content">
        <AccordionHeader size="small" expandIconPosition="end">
          <span className="inspectorSectionHeading">
            <Text weight="semibold">{title}</Text>
            {description && <Text size={200}>{description}</Text>}
          </span>
        </AccordionHeader>
        <AccordionPanel>
          <div className="sectionFields">{children}</div>
        </AccordionPanel>
      </AccordionItem>
    </Accordion>
  );
}
