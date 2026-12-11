import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeContext, type ToolResultMessage } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";

it("keeps native media billing on the active branch across compaction and reopening", async ({ onTestFinished }) => {
	const credentials = AuthStorage.inMemory({
		openai: { type: "oauth", access: "subscription", refresh: "unused", expires: Date.now() + 3600000 },
		"openai-media": { type: "api_key", key: "sk-test-media" },
	});
	const runtime = await ModelRuntime.create({ credentials, modelsPath: null });
	const model = runtime.getModel("openai", "gpt-6.3-astra")!;
	const video: ToolResultMessage = {
		role: "toolResult",
		toolCallId: "read1",
		toolName: "read",
		timestamp: 1,
		isError: false,
		content: [{ type: "text", text: "recording" }],
		media: { type: "video", mimeType: "video/mp4", provider: "openai", data: "YWJj" },
	};
	const audio: ToolResultMessage = {
		...video,
		media: { type: "audio", mimeType: "audio/wav", provider: "openai", data: "YWJj" },
	};
	const text = { role: "user" as const, content: "hi", timestamp: 2 };
	expect(runtime.hasOpenAIMediaKey()).toBe(true);

	const dir = mkdtempSync(join(tmpdir(), "pi-sticky-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const branch = SessionManager.inMemory(dir);
	const other = SessionManager.inMemory(dir);
	const open = async (sessionManager: SessionManager) => {
		const { session } = await createAgentSession({
			agentDir: dir,
			cwd: dir,
			model,
			modelRuntime: runtime,
			sessionManager,
		});
		onTestFinished(() => session.dispose());
		return async (messages: (ToolResultMessage | typeof text)[]) => {
			const requests: string[] = [];
			const stream = await session.agent.streamFunction(
				model,
				normalizeContext({ messages }),
				{
					maxRetries: 0,
					fetch: async (url, init) => {
						if (url === "data:,") return new Response();
						const request = new Request(url, init);
						requests.push(`${new URL(request.url).pathname} ${request.headers.get("authorization")}`);
						return Response.json({ error: { message: "test" } }, { status: 400 });
					},
				},
			);
			await stream.result();
			return requests;
		};
	};
	const run = await open(branch);
	const fresh = await open(other);
	const normal = ["/v1/responses Bearer subscription"];
	const paid = ["/v1/responses Bearer sk-test-media"];
	expect(await run([text])).toEqual(normal);
	expect(await run([{ ...audio, isError: true }])).toEqual(normal);
	expect(await run([{ ...audio, toolName: "other" }])).toEqual(normal);
	expect(await run([video])).toEqual(["/v1/files Bearer sk-test-media"]);
	expect(await run([audio])).toEqual(paid);
	branch.appendMessage(audio);
	expect(await run([audio, text])).toEqual(paid);
	const kept = branch.appendMessage(text);
	branch.appendCompaction("audio summary", kept, 500);
	const resumed = await open(branch);
	expect(await Promise.all([resumed([text]), fresh([text])])).toEqual([paid, normal]);
	expect((await runtime.getAuth("openai"))?.auth.apiKey).toBe("subscription");
});
