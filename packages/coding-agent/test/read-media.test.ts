import { describe, expect, it } from "vitest";
import type { ExtensionToolContext } from "../src/core/extensions/types.ts";
import { createReadToolDefinition } from "../src/core/tools/read.ts";

function context(provider: string, oauth = false, mediaKey = false) {
	return {
		model:
			provider === "google"
				? { provider, id: "gemini-4-neon", api: "google-generative-ai" }
				: { provider, id: "gpt-6.3-astra", api: "openai-responses", baseUrl: "https://api.openai.com/v1" },
		modelRegistry: { isUsingOAuth: () => oauth, hasOpenAIMediaKey: () => mediaKey },
	} as unknown as ExtensionToolContext;
}

function read(path: string, ctx: ExtensionToolContext, chunks: Uint8Array[] = [Buffer.from([0, 255, 97])]) {
	const tool = createReadToolDefinition("/", {
		operations: {
			access: async () => {},
			readFile: async () => {
				throw new Error("unexpected full read");
			},
			async *createReadStream() {
				yield* chunks;
			},
		},
	});
	return tool.execute("call", { path }, undefined, undefined, ctx);
}

describe("read native media", () => {
	it.each([
		["recording.MOV", "video/quicktime"],
		["clip.mp4", "video/mp4"],
		["song.mp3", "audio/mpeg"],
		["voice.wav", "audio/wav"],
	])("preserves %s without text decoding", async (path, mimeType) => {
		const output = await read(path, context("google"));
		expect(output.media).toMatchObject({ mimeType, provider: "google", data: "AP9h" });
		expect(output.content).toEqual([{ type: "text", text: expect.stringContaining(mimeType) }]);
		expect(output.structuredContent).toContain("directly");
	});
	it("refuses unsupported credentials and models before reading", async () => {
		await expect(read("clip.mp4", context("openai", true), [])).rejects.toThrow(/ChatGPT sign-in/);
		await expect(read("clip.mp4", context("other"), [])).rejects.toThrow(/unavailable/);
		expect((await read("clip.mp4", context("openai", true, true))).media?.provider).toBe("openai");
		expect((await read("clip.mp4", context("openai"))).media?.provider).toBe("openai");
	});
	it("rejects oversized and empty media", async () => {
		await expect(read("clip.wav", context("google"), [])).rejects.toThrow(/empty/);
		const chunk = new Uint8Array(1024 * 1024);
		await expect(read("clip.mp4", context("google"), Array(33).fill(chunk))).rejects.toThrow(/32 MiB/);
	});
});
