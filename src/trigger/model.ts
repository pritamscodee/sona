import { createOpenAI } from "@ai-sdk/openai";

const openai = createOpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

// Returns an OpenAI chat model for the given model id (e.g. "gpt-4.1", "gpt-4o-mini").
export const chatModel = (modelId: string) => openai(modelId);