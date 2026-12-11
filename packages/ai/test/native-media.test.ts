import { describe, expect, it } from "vitest";
import { convertMessages } from "../src/api/google-shared.ts";
import { stream } from "../src/api/openai-responses.ts";
import type { Model, ToolMedia, ToolResultMessage } from "../src/types.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

const astra: Model<"openai-responses"> = {
	id: "gpt-6.3-astra",
	name: "Astra",
	api: "openai-responses",
	provider: "openai",
	baseUrl: "https://api.openai.com/v1",
	reasoning: true,
	input: ["text", "image"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 272000,
	maxTokens: 8192,
};
const neon: Model<"google-generative-ai"> = {
	...astra,
	api: "google-generative-ai",
	provider: "google",
	id: "gemini-4-neon",
	baseUrl: "https://generativelanguage.googleapis.com/v1beta",
	compat: undefined,
};

function result(provider: string, type: ToolMedia["type"]): ToolResultMessage {
	return {
		role: "toolResult",
		toolName: "read",
		toolCallId: type,
		isError: false,
		timestamp: 1,
		content: [{ type: "text", text: "Read recording" }],
		media: { type, provider, mimeType: type === "audio" ? "audio/wav" : "video/mp4", data: "AP9h" },
	};
}

describe("native recording transport", () => {
	it("nests the original bytes in the correct Gemini function responses", () => {
		const context = normalizeContext({ messages: [result("google", "audio"), result("google", "video")] });
		const parts = convertMessages(neon, context)[0].parts;
		expect(parts?.map((p) => p.functionResponse?.parts?.[0].inlineData)).toEqual([
			{ mimeType: "audio/wav", data: "AP9h" },
			{ mimeType: "video/mp4", data: "AP9h" },
		]);
	});
	it("does not replay recordings on a different provider or unsupported model", () => {
		const context = normalizeContext({ messages: [result("openai", "video"), result("google", "audio")] });
		const parts = convertMessages({ ...neon, id: "gemini-2.5-flash" }, context)[0].parts;
		expect(parts?.every((p) => !p.functionResponse?.parts)).toBe(true);
		expect(convertMessages(neon, context)[0].parts?.[0].functionResponse?.response).toEqual({
			output: expect.stringContaining("omitted"),
		});
		expect(convertMessages(neon, context)[0].parts?.[1].functionResponse?.parts).toHaveLength(1);
	});
	it("restores client tools and avoids reuploading a prior video on follow-up", async () => {
		const context = normalizeContext({
			messages: [result("openai", "video"), { role: "user", content: "Read another file", timestamp: 2 }],
			tools: [{ name: "read", description: "read", parameters: { type: "object", properties: {} } }],
		});
		let payload: unknown;
		await stream(astra, context, {
			apiKey: "sk-test",
			maxRetries: 0,
			onPayload: (params) => {
				payload = params;
			},
			fetch: async () => Response.json({ error: { message: "planned failure" } }, { status: 400 }),
		}).result();
		expect(payload).toMatchObject({ tools: [{ type: "function", name: "read" }] });
	});
	it.each(["sk-test", "subscription"])(
		"sends media only with API key auth (%s) and cleans uploads on failure",
		async (apiKey) => {
			const requests: string[] = [];
			let payload: unknown;
			let form: FormData | undefined;
			const context = normalizeContext({
				messages: [result("openai", "audio"), result("openai", "video")],
				tools: [{ name: "read", description: "read", parameters: { type: "object", properties: {} } }],
			});
			await stream(astra, context, {
				apiKey,
				maxRetries: 0,
				fetch: async (url, init) => {
					if (url === "data:,") return new Response(); // SDK multipart capability probe
					const request = new Request(url, init);
					const path = new URL(request.url).pathname;
					requests.push(`${request.method} ${path}`);
					if (path === "/v1/files") {
						form = await request.formData();
						return Response.json({ id: "file-123" });
					}
					if (request.method === "DELETE") return Response.json({ deleted: true });
					payload = await request.json();
					return Response.json({ error: { message: "planned failure" } }, { status: 400 });
				},
			}).result();
			if (apiKey === "subscription") {
				expect(requests).toEqual(["POST /v1/responses"]);
				expect(payload).toMatchObject({
					input: [{ type: "function_call_output" }, { type: "function_call_output" }],
				});
				return;
			}
			await expect
				.poll(() => requests)
				.toEqual(["POST /v1/files", "POST /v1/responses", "DELETE /v1/files/file-123"]);
			expect(form?.get("purpose")).toBe("user_data");
			expect(form?.get("expires_after[seconds]")).toBe("3600");
			expect(new Uint8Array(await (form?.get("file") as File).arrayBuffer())).toEqual(new Uint8Array([0, 255, 97]));
			expect(payload).toMatchObject({
				tools: [{ type: "video_read", execution: "server" }],
				input: [
					{ type: "function_call_output", call_id: "audio" },
					{ role: "user", content: [{ type: "input_audio", audio_url: "data:audio/wav;base64,AP9h" }] },
					{ type: "function_call_output", call_id: "video" },
					{ role: "user", content: [{ type: "input_video_reference", execution: "server", file_id: "file-123" }] },
				],
			});
		},
	);
});
