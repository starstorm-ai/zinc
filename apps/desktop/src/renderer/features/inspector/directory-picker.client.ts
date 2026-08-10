import { desktopClient } from "../../app/desktop-client";

export const directoryPickerClient = {
  selectDirectory(defaultPath = "") {
    return desktopClient.selectDirectory(defaultPath);
  },
};
