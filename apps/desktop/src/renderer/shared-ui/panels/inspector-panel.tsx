import React from "react";
import {
  DrawerBody,
  DrawerFooter,
  DrawerHeader,
  DrawerHeaderTitle,
  InlineDrawer,
  Text
} from "@fluentui/react-components";
import "./inspector-panel.css";

export interface InspectorPanelProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  avatar?: React.ReactNode;
  headerAction?: React.ReactElement;
  footer?: React.ReactNode;
  children: React.ReactNode;
  eyebrow?: React.ReactNode;
  bodyRef?: React.Ref<HTMLDivElement>;
  className?: string;
  ariaLabel?: string;
  open?: boolean;
  position?: "start" | "end";
  separator?: boolean;
}

export function InspectorPanel({
  title,
  subtitle,
  avatar,
  headerAction,
  footer,
  children,
  eyebrow = "Inspector",
  bodyRef,
  className,
  ariaLabel = "Inspector",
  open = true,
  position = "end",
  separator = true
}: InspectorPanelProps) {
  return (
    <InlineDrawer
      as="aside"
      className={["sharedInspectorPanel", className].filter(Boolean).join(" ")}
      open={open}
      position={position}
      separator={separator}
      aria-label={ariaLabel}
    >
      <DrawerHeader className="sharedInspectorHeader">
        {eyebrow && <Text className="sharedInspectorEyebrow" size={100} weight="semibold">{eyebrow}</Text>}
        <DrawerHeaderTitle
          className="sharedInspectorTitle"
          heading={{ as: "div", role: "heading", "aria-level": 2 }}
          action={headerAction}
        >
          <span className="sharedInspectorSummary">
            {avatar}
            <span className="sharedInspectorObjectText">
              <Text className="sharedInspectorObjectTitle" size={400} weight="semibold">{title}</Text>
              {subtitle && <Text className="sharedInspectorObjectType" size={200}>{subtitle}</Text>}
            </span>
          </span>
        </DrawerHeaderTitle>
      </DrawerHeader>
      <DrawerBody ref={bodyRef} className="sharedInspectorBody">{children}</DrawerBody>
      {footer && <DrawerFooter className="sharedInspectorFooter">{footer}</DrawerFooter>}
    </InlineDrawer>
  );
}
