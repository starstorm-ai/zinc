import { BrowserWindow, dialog, type OpenDialogOptions, type WebContents } from "electron";

export class FileDialogService {
  private directoryRequest: Promise<string | undefined> | undefined;
  private workflowFileRequest: Promise<string | undefined> | undefined;

  constructor(private readonly getMainWindow: () => BrowserWindow | undefined) {}

  selectDirectory(
    sender: WebContents,
    options: Pick<OpenDialogOptions, "title" | "defaultPath">,
  ): Promise<string | undefined> {
    if (this.directoryRequest) return this.directoryRequest;
    const ownerWindow = this.ownerWindow(sender);
    const dialogOptions: OpenDialogOptions = {
      ...options,
      properties: process.platform === "darwin" ? ["openDirectory", "createDirectory"] : ["openDirectory"],
    };
    const request = this.show(ownerWindow, dialogOptions)
      .then((result) => result.canceled ? undefined : result.filePaths[0])
      .finally(() => {
        if (this.directoryRequest === request) this.directoryRequest = undefined;
      });
    this.directoryRequest = request;
    return request;
  }

  selectWorkflowFile(sender: WebContents, defaultPath: string): Promise<string | undefined> {
    if (this.workflowFileRequest) return this.workflowFileRequest;
    const ownerWindow = this.ownerWindow(sender);
    const request = this.show(ownerWindow, {
      title: "Choose workflow",
      defaultPath: defaultPath || undefined,
      properties: ["openFile"],
      filters: [
        { name: "Any Harness workflows", extensions: ["json"] },
        { name: "All files", extensions: ["*"] },
      ],
    })
      .then((result) => result.canceled ? undefined : result.filePaths[0])
      .finally(() => {
        if (this.workflowFileRequest === request) this.workflowFileRequest = undefined;
      });
    this.workflowFileRequest = request;
    return request;
  }

  private ownerWindow(sender: WebContents) {
    const owner = BrowserWindow.fromWebContents(sender) ?? this.getMainWindow();
    if (owner && !owner.isDestroyed()) {
      owner.focus();
      return owner;
    }
    return undefined;
  }

  private show(owner: BrowserWindow | undefined, options: OpenDialogOptions) {
    return owner && !owner.isDestroyed()
      ? dialog.showOpenDialog(owner, options)
      : dialog.showOpenDialog(options);
  }
}

