import React from "react";
import { createRoot } from "react-dom/client";
import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { DesktopApp } from "./app/desktop-app";

createRoot(document.getElementById("root")!).render(
  <FluentProvider className="fluentAppRoot" theme={webLightTheme}>
    <DesktopApp />
  </FluentProvider>
);
