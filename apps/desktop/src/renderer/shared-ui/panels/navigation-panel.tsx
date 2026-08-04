import React from "react";
import {
  NavDrawer,
  NavDrawerBody,
  NavDrawerFooter,
  NavDrawerHeader,
  Text
} from "@fluentui/react-components";
import "./navigation-panel.css";

export interface NavigationPanelProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  headerAction?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
  ariaLabel?: string;
  open?: boolean;
  selectedValue?: string;
  selectedCategoryValue?: string;
  openCategories?: string[];
  onCategoryToggle?: (categoryValue: string) => void;
  onItemSelect?: (value: string) => void;
  onOpenChange?: (open: boolean) => void;
}

export function NavigationPanel({
  title,
  description,
  headerAction,
  children,
  footer,
  className,
  ariaLabel = "Navigation",
  open = true,
  selectedValue,
  selectedCategoryValue,
  openCategories,
  onCategoryToggle,
  onItemSelect,
  onOpenChange
}: NavigationPanelProps) {
  return (
    <NavDrawer
      className={["navigationPanel", className].filter(Boolean).join(" ")}
      aria-label={ariaLabel}
      open={open}
      type="inline"
      density="small"
      selectedValue={selectedValue}
      selectedCategoryValue={selectedCategoryValue}
      openCategories={openCategories}
      onNavCategoryItemToggle={(_event, data) => onCategoryToggle?.(String(data.categoryValue ?? ""))}
      onNavItemSelect={(_event, data) => onItemSelect?.(String(data.value ?? ""))}
      onOpenChange={(_event, data) => onOpenChange?.(data.open)}
    >
      <NavDrawerHeader className="navigationPanelHeader">
        <div className="navigationPanelHeading">
          <Text weight="semibold" size={400}>{title}</Text>
          {description && <Text size={200}>{description}</Text>}
        </div>
        {headerAction}
      </NavDrawerHeader>
      <NavDrawerBody className="navigationPanelBody">{children}</NavDrawerBody>
      {footer && <NavDrawerFooter className="navigationPanelFooter">{footer}</NavDrawerFooter>}
    </NavDrawer>
  );
}
