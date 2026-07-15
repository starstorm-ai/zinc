import http from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import Ajv, { type ValidateFunction } from "ajv";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { AnyZodObject } from "zod";
import type { AgentResultContract } from "../../../shared/types";
import type { AgentRuntimeEvent, AgentRuntimeResult } from "../core/events";
import { createId, nowIso } from "../../util/id";
import { AgentResultRepository, RuntimeMcpResultError, type ResultBindingContext } from "./result-repository";
import {
  registerArtifactInputSchema,
  reportIssueInputSchema,
  reportMetricInputSchema,
  submitResultInputSchema,
  type RegisterArtifactInput,
  type ReportIssueInput,
  type ReportMetricInput,
  type SubmitResultInput
} from "./schemas";

export interface RuntimeMcpBindingDescriptor {
  bindingId: string;
  serverName: "any-harness-runtime";
  url: string;
  headers: Record<string, string>;
  tools: string[];
  developerInstructions: string;
}

export interface CreateRuntimeMcpBindingInput {
  sessionId: string;
  runId: string;
  nodeId: string;
  executionId: string;
  attempt: number;
  workspaceRoot: string;
  timeoutSec: number;
  contract: AgentResultContract;
  onEvent(event: AgentRuntimeEvent): void;
}

interface ActiveBinding {
  context: ResultBindingContext;
  token: string;
  workspaceRoot: string;
  contract: AgentResultContract;
  validateOutput?: ValidateFunction;
  onEvent(event: AgentRuntimeEvent): void;
}

export class RuntimeMcpService {
  private readonly ajv = new Ajv({ strict: true, allErrors: true, allowUnionTypes: false });
  private readonly bindings = new Map<string, ActiveBinding>();
  private server: http.Server | undefined;
  private baseUrl: string | undefined;

  constructor(private readonly repository: AgentResultRepository) {}

  async createBinding(input: CreateRuntimeMcpBindingInput): Promise<RuntimeMcpBindingDescriptor | undefined> {
    if (!needsRuntimeMcp(input.contract)) return undefined;
    await this.ensureServer();
    const bindingId = createId("armb");
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + Math.max(1, input.timeoutSec) * 1000 + 30_000).toISOString();
    let validateOutput: ValidateFunction | undefined;
    if (input.contract.outputSchema) {
      try {
        validateOutput = this.ajv.compile(input.contract.outputSchema);
      } catch (error) {
        throw new RuntimeMcpResultError("AGENT_RESULT_SCHEMA_INVALID", error instanceof Error ? error.message : String(error));
      }
    }
    const context: ResultBindingContext = {
      bindingId, sessionId: input.sessionId, runId: input.runId, nodeId: input.nodeId, executionId: input.executionId,
      attempt: input.attempt, expiresAt,
      capabilities: {
        submitResult: input.contract.submission !== "disabled",
        artifacts: input.contract.evidence.artifacts,
        metrics: input.contract.evidence.metrics,
        issues: input.contract.evidence.issues
      }
    };
    await this.repository.createBinding(context);
    this.bindings.set(bindingId, { context, token, workspaceRoot: input.workspaceRoot, contract: input.contract, validateOutput, onEvent: input.onEvent });
    return {
      bindingId,
      serverName: "any-harness-runtime",
      url: `${this.baseUrl}/mcp/${bindingId}`,
      headers: { Authorization: `Bearer ${token}` },
      tools: enabledTools(input.contract),
      developerInstructions: buildDeveloperInstructions(input.contract)
    };
  }

  async finalizeBinding(bindingId: string | undefined, processStatus: AgentRuntimeResult["processStatus"]) {
    if (!bindingId) return undefined;
    const binding = this.bindings.get(bindingId);
    if (!binding) throw new RuntimeMcpResultError("BINDING_NOT_FOUND", `Runtime MCP binding not found: ${bindingId}`);
    const finalized = await this.repository.finalize(binding.context, processStatus);
    const final = finalized.structuredResult;
    if (final) {
      binding.onEvent({
        type: "result_submission", status: "finalized", submissionId: final.submissionId, revision: final.revision,
        outcome: final.outcome, summary: final.summary, output: final.output, executionId: binding.context.executionId, ts: nowIso()
      });
    }
    return finalized;
  }

  async closeBinding(bindingId: string | undefined) {
    if (!bindingId) return;
    await this.repository.closeBinding(bindingId);
    this.bindings.delete(bindingId);
  }

  async close() {
    for (const bindingId of [...this.bindings.keys()]) await this.closeBinding(bindingId);
    if (!this.server) return;
    await new Promise<void>((resolve, reject) => this.server!.close((error) => error ? reject(error) : resolve()));
    this.server = undefined;
    this.baseUrl = undefined;
  }

  private async ensureServer() {
    if (this.server) return;
    this.server = http.createServer((request, response) => void this.handleRequest(request, response));
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(0, "127.0.0.1", () => {
        this.server!.off("error", reject);
        resolve();
      });
    });
    this.server.unref();
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("Runtime MCP server did not expose a TCP address.");
    this.baseUrl = `http://127.0.0.1:${address.port}`;
  }

  private async handleRequest(request: http.IncomingMessage, response: http.ServerResponse) {
    try {
      const url = new URL(request.url ?? "/", this.baseUrl ?? "http://127.0.0.1");
      const match = /^\/mcp\/([^/]+)$/.exec(url.pathname);
      const binding = match ? this.bindings.get(match[1]) : undefined;
      if (!binding || !authorized(request, binding.token) || Date.parse(binding.context.expiresAt) <= Date.now()) {
        writeJson(response, 401, { jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized Runtime MCP binding." }, id: null });
        return;
      }
      if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        writeJson(response, 405, { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
        return;
      }
      const body = await readJsonBody(request, 1_048_576);
      const mcp = this.createMcpServer(binding);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await mcp.connect(transport);
      response.once("close", () => {
        void transport.close();
        void mcp.close();
      });
      await transport.handleRequest(request, response, body);
    } catch (error) {
      if (!response.headersSent) {
        writeJson(response, 500, { jsonrpc: "2.0", error: { code: -32603, message: error instanceof Error ? error.message : String(error) }, id: null });
      }
    }
  }

  private createMcpServer(binding: ActiveBinding) {
    const server = new McpServer({ name: "any-harness-runtime", version: "0.2.0" });
    if (binding.contract.submission !== "disabled") {
      registerRuntimeTool(server, "submit_result", {
        title: "Submit execution result",
        description: "Submit the structured business result for this execution. Acceptance does not complete the turn; finish your response normally after calling this tool.",
      }, submitResultInputSchema, async (input) => this.toolResult(async () => this.submitResult(binding, input)));
    }
    if (binding.contract.evidence.artifacts) {
      registerRuntimeTool(server, "register_artifact", {
        title: "Register artifact",
        description: "Register an existing file inside the current execution workspace as evidence.",
      }, registerArtifactInputSchema, async (input) => this.toolResult(async () => this.registerArtifact(binding, input)));
    }
    if (binding.contract.evidence.metrics) {
      registerRuntimeTool(server, "report_metric", {
        title: "Report metric",
        description: "Record a structured metric for this execution.",
      }, reportMetricInputSchema, async (input) => this.toolResult(async () => this.reportMetric(binding, input)));
    }
    if (binding.contract.evidence.issues) {
      registerRuntimeTool(server, "report_issue", {
        title: "Report issue",
        description: "Record a risk, warning, blocker, or error discovered by this execution.",
      }, reportIssueInputSchema, async (input) => this.toolResult(async () => this.reportIssue(binding, input)));
    }
    return server;
  }

  private async submitResult(binding: ActiveBinding, input: SubmitResultInput) {
    try {
      const outputBytes = Buffer.byteLength(JSON.stringify(input.output ?? null), "utf8");
      if (outputBytes > binding.contract.maxBytes) throw new RuntimeMcpResultError("AGENT_RESULT_TOO_LARGE", `Structured output exceeds ${binding.contract.maxBytes} bytes.`, { outputBytes });
      if (binding.validateOutput && !binding.validateOutput(input.output)) {
        throw new RuntimeMcpResultError("AGENT_RESULT_INVALID", "Structured output does not match result.outputSchema.", binding.validateOutput.errors);
      }
      const record = await this.repository.acceptSubmission(binding.context, input, binding.contract.allowRevisions);
      binding.onEvent({
        type: "result_submission", status: "accepted", submissionId: record.id, revision: record.revision,
        outcome: record.outcome, summary: record.summary, output: record.outputJson, executionId: binding.context.executionId, ts: record.createdAt
      });
      return { accepted: true, submissionId: record.id, revision: record.revision, executionId: binding.context.executionId };
    } catch (error) {
      const normalized = normalizeResultError(error);
      const rejected = await this.repository.rejectSubmission(binding.context, input, normalized);
      binding.onEvent({
        type: "result_submission", status: "rejected", submissionId: rejected.id, revision: rejected.revision,
        error: { code: normalized.code, message: normalized.message, details: normalized.details }, executionId: binding.context.executionId, ts: rejected.createdAt
      });
      throw normalized;
    }
  }

  private async registerArtifact(binding: ActiveBinding, input: RegisterArtifactInput) {
    const workspace = await fsp.realpath(binding.workspaceRoot);
    const candidate = await fsp.realpath(path.resolve(workspace, input.path));
    if (!isInside(workspace, candidate)) throw new RuntimeMcpResultError("ARTIFACT_PATH_OUTSIDE_WORKSPACE", "Artifact path must stay inside the execution workspace.");
    const stat = await fsp.stat(candidate);
    if (!stat.isFile()) throw new RuntimeMcpResultError("ARTIFACT_NOT_FILE", "Artifact path must reference a file.");
    const record = await this.repository.addArtifact(binding.context, input, candidate);
    binding.onEvent({
      type: "result_artifact", artifactId: record.id, kind: record.kind, path: record.path, label: record.label,
      mediaType: record.mediaType, executionId: binding.context.executionId, ts: record.createdAt
    });
    return { artifactId: record.id, path: record.path };
  }

  private async reportMetric(binding: ActiveBinding, input: ReportMetricInput) {
    const record = await this.repository.addMetric(binding.context, input);
    binding.onEvent({
      type: "result_metric", metricId: record.id, name: record.name, value: record.value, unit: record.unit,
      executionId: binding.context.executionId, ts: record.createdAt
    });
    return { metricId: record.id };
  }

  private async reportIssue(binding: ActiveBinding, input: ReportIssueInput) {
    const record = await this.repository.addIssue(binding.context, input);
    binding.onEvent({
      type: "result_issue", issueId: record.id, severity: record.severity, code: record.code, message: record.message,
      details: record.detailsJson, executionId: binding.context.executionId, ts: record.createdAt
    });
    return { issueId: record.id };
  }

  private async toolResult(run: () => Promise<Record<string, unknown>>) {
    try {
      const result = await run();
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      const normalized = normalizeResultError(error);
      return {
        content: [{ type: "text" as const, text: JSON.stringify({ code: normalized.code, message: normalized.message, details: normalized.details }) }],
        isError: true
      };
    }
  }
}

interface RuntimeToolResponse {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

interface RuntimeToolRegistrar {
  registerTool(
    name: string,
    config: { title?: string; description?: string; inputSchema: AnyZodObject["shape"] },
    callback: (input: unknown) => Promise<RuntimeToolResponse>
  ): unknown;
}

function registerRuntimeTool<TSchema extends AnyZodObject>(
  server: McpServer,
  name: string,
  config: { title: string; description: string },
  schema: TSchema,
  callback: (input: ReturnType<TSchema["parse"]>) => Promise<RuntimeToolResponse>
) {
  (server as unknown as RuntimeToolRegistrar).registerTool(
    name,
    { ...config, inputSchema: schema.shape },
    (input) => callback(schema.parse(input) as ReturnType<TSchema["parse"]>)
  );
}

function needsRuntimeMcp(contract: AgentResultContract) {
  return contract.submission !== "disabled" || contract.evidence.artifacts || contract.evidence.metrics || contract.evidence.issues;
}

function enabledTools(contract: AgentResultContract) {
  const tools: string[] = [];
  if (contract.submission !== "disabled") tools.push("submit_result");
  if (contract.evidence.artifacts) tools.push("register_artifact");
  if (contract.evidence.metrics) tools.push("report_metric");
  if (contract.evidence.issues) tools.push("report_issue");
  return tools;
}

function buildDeveloperInstructions(contract: AgentResultContract) {
  const lines = ["An execution-scoped MCP server named any-harness-runtime is available."];
  if (contract.submission === "required") lines.push("Before finishing, you must call submit_result with a valid outcome, concise summary, and schema-compliant output.");
  else if (contract.submission === "optional") lines.push("Use submit_result when you have a structured business result to report.");
  if (contract.evidence.artifacts) lines.push("Use register_artifact for useful files created in the workspace.");
  if (contract.evidence.issues) lines.push("Use report_issue for blockers, risks, or important warnings.");
  return lines.join("\n");
}

function authorized(request: http.IncomingMessage, expectedToken: string) {
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith("Bearer ")) return false;
  const actual = Buffer.from(authorization.slice(7));
  const expected = Buffer.from(expectedToken);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function readJsonBody(request: http.IncomingMessage, maxBytes: number) {
  return new Promise<unknown>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("Runtime MCP request body is too large."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

function writeJson(response: http.ServerResponse, status: number, body: unknown) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify(body));
}

function isInside(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function normalizeResultError(error: unknown) {
  return error instanceof RuntimeMcpResultError
    ? error
    : new RuntimeMcpResultError("RUNTIME_MCP_ERROR", error instanceof Error ? error.message : String(error));
}
