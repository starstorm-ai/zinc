import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { HarnessRuntimePort } from "../ports";

type HarnessRuntimeEvent =
  | { type: "done"; outcome: "success" | "partial" | "blocked" | "failed"; summary: string; ts: string; runId?: string; nodeId?: string; token?: string }
  | { type: "metric"; name: string; value: string | number | boolean; ts: string; runId?: string; nodeId?: string; token?: string }
  | { type: "issue"; severity: "info" | "warning" | "error"; message: string; ts: string; runId?: string; nodeId?: string; token?: string }
  | { type: "artifact"; artifactType: string; artifactPath: string; ts: string; runId?: string; nodeId?: string; token?: string }
  | { type: "report"; summary: string; ts: string; runId?: string; nodeId?: string; token?: string };

export class HarnessRuntimeService implements HarnessRuntimePort {
  async prepareNodeSession(input: { runId: string; nodeId: string; workspaceRoot: string }) {
    const token = crypto.randomBytes(24).toString("hex");
    const reportDir = path.join(input.workspaceRoot, ".harness", "runs", input.runId, "reports", input.nodeId);
    await fs.mkdir(reportDir, { recursive: true });
    const env = {
      HARNESS_RUN_ID: input.runId,
      HARNESS_NODE_ID: input.nodeId,
      HARNESS_SESSION_TOKEN: token,
      HARNESS_REPORT_DIR: reportDir,
      HARNESS_WORKSPACE: input.workspaceRoot
    };
    return {
      token,
      reportDir,
      env,
      instructions: [
        "You are running inside Any Harness.",
        "When finished, call:",
        '  harness done --outcome success|partial|blocked|failed --summary "..."',
        "You may also call harness report, harness metric, harness issue, and harness artifact."
      ].join("\n")
    };
  }

  async readNodeEvents(input: { runId: string; nodeId: string; reportDir: string; token: string }) {
    const filePath = path.join(input.reportDir, "events.ndjson");
    try {
      const raw = await fs.readFile(filePath, "utf8");
      return raw
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line) as HarnessRuntimeEvent)
        .filter((event) => (!event.runId || event.runId === input.runId) && (!event.nodeId || event.nodeId === input.nodeId))
        .map(({ runId: _runId, nodeId: _nodeId, token: _token, ...event }) => event);
    } catch {
      return [];
    }
  }
}
