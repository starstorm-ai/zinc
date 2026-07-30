import React from "react";
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Button,
  DrawerBody,
  DrawerFooter,
  DrawerHeader,
  DrawerHeaderTitle,
  InlineDrawer,
  Tab,
  TabList,
  Text,
  Toolbar,
  ToolbarButton,
  Tooltip
} from "@fluentui/react-components";
import {
  ArrowReset20Regular,
  Copy20Regular,
  DocumentData20Regular,
  Save20Regular,
  Settings20Regular
} from "@fluentui/react-icons";

export function InspectorDrawer({
  bodyRef,
  className,
  title,
  typeLabel,
  objectId,
  avatar,
  status,
  children,
  onReset,
  onApply
}: {
  bodyRef?: React.Ref<HTMLDivElement>;
  className?: string;
  title: string;
  typeLabel: string;
  objectId?: string;
  avatar?: React.ReactNode;
  status?: React.ReactNode;
  children: React.ReactNode;
  onReset: () => void;
  onApply: () => void;
}) {
  const copyObjectId = () => {
    if (objectId) void navigator.clipboard.writeText(objectId);
  };

  return (
    <InlineDrawer
      as="aside"
      className={className}
      open
      position="end"
      separator
      aria-label={`${typeLabel} inspector`}
    >
      <DrawerHeader className="inspectorDrawerHeader">
        <div className="inspectorEyebrowRow">
          <Text className="inspectorEyebrow" size={100} weight="semibold">Inspector</Text>
          {status}
        </div>
        <DrawerHeaderTitle
          className="inspectorDrawerTitle"
          heading={{ as: "div", role: "heading", "aria-level": 2 }}
          action={objectId ? (
            <Toolbar size="small" aria-label="Inspector actions">
              <Tooltip content="Copy object ID" relationship="label">
                <ToolbarButton
                  aria-label="Copy object ID"
                  icon={<Copy20Regular />}
                  onClick={copyObjectId}
                />
              </Tooltip>
            </Toolbar>
          ) : undefined}
        >
          <span className="inspectorObjectSummary">
            {avatar}
            <span className="inspectorObjectText">
              <Text className="inspectorObjectTitle" size={400} weight="semibold">{title}</Text>
              <Text className="inspectorObjectType" size={200}>{typeLabel}</Text>
            </span>
          </span>
        </DrawerHeaderTitle>
      </DrawerHeader>

      <DrawerBody ref={bodyRef} className="inspectorDrawerBody">
        {children}
      </DrawerBody>

      <DrawerFooter className="inspectorDrawerFooter">
        <Tooltip content="Restore values from when this object was selected" relationship="description">
          <Button appearance="subtle" icon={<ArrowReset20Regular />} onClick={onReset}>
            Reset
          </Button>
        </Tooltip>
        <Button appearance="primary" icon={<Save20Regular />} onClick={onApply}>
          Apply
        </Button>
      </DrawerFooter>
    </InlineDrawer>
  );
}

export function InspectorTabs({
  advanced,
  onAdvancedChange,
  ariaLabel = "Inspector view",
  primaryLabel = "Properties",
  secondaryLabel = "Data"
}: {
  advanced: boolean;
  onAdvancedChange: (advanced: boolean) => void;
  ariaLabel?: string;
  primaryLabel?: string;
  secondaryLabel?: string;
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
      <Tab icon={<Settings20Regular />} value="properties">{primaryLabel}</Tab>
      <Tab icon={<DocumentData20Regular />} value="advanced">{secondaryLabel}</Tab>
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
