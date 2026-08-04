import type { AgentProfile } from "@any-harness/sdk/api";

export interface AgentDetection {
  profile: AgentProfile;
  installed: boolean;
  modes: string[];
}
