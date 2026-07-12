#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

type HarnessEvent =
  | { type: "done"; outcome: string; summary: string; ts: string; runId: string; nodeId: string }
  | { type: "metric"; name: string; value: string; ts: string; runId: string; nodeId: string }
  | { type: "issue"; severity: string; message: string; ts: string; runId: string; nodeId: string }
  | { type: "artifact"; artifactType: string; artifactPath: string; ts: string; runId: string; nodeId: string }
  | { type: "report"; summary: string; ts: string; runId: string; nodeId: string };

const args = process.argv.slice(2);
const command = args[0];

try {
  run(command, args.slice(1));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

function run(commandName: string | undefined, rest: string[]) {
  const context = readContext();
  if (commandName === "context") {
    console.log(JSON.stringify(context, null, 2));
    return;
  }
  if (commandName === "done") {
    const outcome = flag(rest, "--outcome") ?? "unknown";
    const summary = flag(rest, "--summary") ?? "";
    writeEvent(context, { type: "done", outcome, summary, ts: new Date().toISOString(), runId: context.runId, nodeId: context.nodeId });
    return;
  }
  if (commandName === "metric") {
    const name = flag(rest, "--name") ?? "metric";
    const value = flag(rest, "--value") ?? "";
    writeEvent(context, { type: "metric", name, value, ts: new Date().toISOString(), runId: context.runId, nodeId: context.nodeId });
    return;
  }
  if (commandName === "issue") {
    const severity = flag(rest, "--severity") ?? "info";
    const message = flag(rest, "--message") ?? "";
    writeEvent(context, { type: "issue", severity, message, ts: new Date().toISOString(), runId: context.runId, nodeId: context.nodeId });
    return;
  }
  if (commandName === "artifact") {
    const artifactType = flag(rest, "--type") ?? "other";
    const artifactPath = flag(rest, "--path") ?? "";
    assertSafePath(context, artifactPath);
    writeEvent(context, { type: "artifact", artifactType, artifactPath, ts: new Date().toISOString(), runId: context.runId, nodeId: context.nodeId });
    return;
  }
  if (commandName === "report") {
    const summary = flag(rest, "--summary") ?? readFileFlag(rest, "--file") ?? "";
    writeEvent(context, { type: "report", summary, ts: new Date().toISOString(), runId: context.runId, nodeId: context.nodeId });
    return;
  }
  throw new Error("Usage: harness context|done|report|metric|issue|artifact");
}

function readContext() {
  const reportDir = process.env.HARNESS_REPORT_DIR;
  const runId = process.env.HARNESS_RUN_ID;
  const nodeId = process.env.HARNESS_NODE_ID;
  const token = process.env.HARNESS_SESSION_TOKEN;
  if (!reportDir || !runId || !nodeId || !token) {
    throw new Error("Missing HARNESS_* environment variables.");
  }
  return {
    runId,
    nodeId,
    token,
    reportDir: path.resolve(reportDir),
    workspace: path.resolve(process.env.HARNESS_WORKSPACE ?? process.cwd())
  };
}

function writeEvent(context: ReturnType<typeof readContext>, event: HarnessEvent) {
  fs.mkdirSync(context.reportDir, { recursive: true });
  fs.appendFileSync(path.join(context.reportDir, "events.ndjson"), `${JSON.stringify(event)}\n`, "utf8");
  fs.writeFileSync(path.join(context.reportDir, "final-report.json"), JSON.stringify(event, null, 2), "utf8");
}

function flag(args: string[], name: string) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function readFileFlag(args: string[], name: string) {
  const filePath = flag(args, name);
  if (!filePath) return undefined;
  return fs.readFileSync(path.resolve(filePath), "utf8");
}

function assertSafePath(context: ReturnType<typeof readContext>, candidate: string) {
  if (!candidate) return;
  const resolved = path.resolve(candidate);
  const allowed = [context.workspace, context.reportDir].some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`));
  if (!allowed) throw new Error("Artifact path must stay inside workspace or report dir.");
}
