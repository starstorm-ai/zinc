import type { AgentRuntimePort } from "../ports";
import type { AgentRunInput, AgentRunResult } from "./agent-adapter-service";

export class MockAgentRuntime implements AgentRuntimePort {
  async run(input: AgentRunInput, signal: AbortSignal): Promise<AgentRunResult> {
    const lines = [
      `[mock-agent:${input.profile.type}] run=${input.runId} node=${input.nodeId}`,
      `Profile: ${input.profile.name}`,
      `Prompt: ${input.prompt || "(empty)"}`,
      "Mock agent completed deterministically. Replace AgentRuntimePort to call a real CLI."
    ];
    const output: string[] = [];
    for (const line of lines) {
      if (signal.aborted) {
        return {
          exitCode: null,
          processStatus: "canceled",
          outputText: output.join("\n"),
          agentReportedOutcome: "unknown",
          summary: "Mock agent was canceled."
        };
      }
      output.push(line);
      input.onEvent({ type: "stdout", chunk: `${line}\n` });
      await delay(120);
    }
    return {
      exitCode: 0,
      processStatus: "completed",
      outputText: output.join("\n"),
      agentReportedOutcome: "success",
      summary: "Mock agent completed through AgentRuntimePort."
    };
  }
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
