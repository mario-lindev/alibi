/**
 * SIMULATION ONLY: the stand-in for the model behind the crew's five agents, as an Omega model
 * provider. What it says is in `answers.ts`.
 */
import type { ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";
import { requestToPrompt } from "../src/agents/models.ts";
import { simAnswer, type SimBrainOptions } from "./answers.ts";

export { simAnswer, type SimBrainOptions } from "./answers.ts";

/** The stand-in as an Omega model provider, for tests that run the crew inside the test process. */
export function simBrain(options: SimBrainOptions = {}): ModelProvider {
  return {
    id: "sim-brain",
    supports: ["text"],
    generate: (request: ModelRequest): Promise<ModelResponse> => Promise.resolve({ content: simAnswer(requestToPrompt(request), options) })
  };
}
