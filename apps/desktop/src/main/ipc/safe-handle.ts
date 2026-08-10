import type { IpcMainInvokeEvent } from "electron";
import type { z } from "zod";

export type TrustedIpcSender = (event: IpcMainInvokeEvent) => boolean;

export function safeHandle<TArgs extends unknown[], TResult>(
  schema: z.ZodType<TArgs>,
  isTrustedSender: TrustedIpcSender,
  handler: (args: TArgs, event: IpcMainInvokeEvent) => Promise<TResult> | TResult,
) {
  return async (event: IpcMainInvokeEvent, ...rawArgs: unknown[]) => {
    if (!isTrustedSender(event)) throw ipcError("UNAUTHORIZED", "Untrusted IPC sender");
    const parsed = schema.safeParse(rawArgs);
    if (!parsed.success) throw ipcError("BAD_REQUEST", "Invalid IPC payload");
    return handler(parsed.data, event);
  };
}

function ipcError(code: "BAD_REQUEST" | "UNAUTHORIZED", message: string) {
  return Object.assign(new Error(message), { code });
}

