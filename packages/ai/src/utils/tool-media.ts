import type { Api, Model, ToolMedia } from "../types.ts";

/** Native read transports, independent of the image-only model catalog in Pi 1.10. */
export function mediaTransport(model: Model<Api>): "gemini" | "astra" | undefined {
	if (model.provider === "google" && model.api === "google-generative-ai" && /^gemini-[34][.-]/.test(model.id)) {
		return "gemini";
	}
	if (
		model.provider === "openai" &&
		model.api === "openai-responses" &&
		model.baseUrl === "https://api.openai.com/v1" &&
		/^gpt-6\.3-astra(?:-\d{4}-\d{2}-\d{2})?$/.test(model.id)
	) {
		return "astra";
	}
	return undefined;
}

/** A historical read stays in the transcript but never crosses provider boundaries. */
export function canReplayMedia(model: Model<Api>, media: ToolMedia): boolean {
	return media.provider === model.provider && mediaTransport(model) !== undefined;
}
