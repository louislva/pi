import type OpenAI from "openai";
import type { ResponseCreateParamsStreaming, ResponseInputItem, Tool } from "openai/resources/responses/responses.js";
import type { ToolMedia } from "../types.ts";

export interface MediaPosition {
	media: ToolMedia;
	index: number;
}

type RecordingPart =
	| { type: "input_audio"; audio_url: string }
	| { type: "input_video_reference"; execution: "server"; file_id: string };

/**
 * Responses accepts recordings as user input, not as ordinary function outputs.
 * Insert them next to the tool results that introduced them. The SDK bundled
 * with Pi 1.10 predates these wire types; keep the casts at this boundary.
 */
export async function attachRecordings(
	client: OpenAI,
	params: ResponseCreateParamsStreaming,
	recordings: MediaPosition[],
	uploads: string[],
	signal?: AbortSignal,
): Promise<void> {
	if (!recordings.length) return;
	const input = params.input;
	if (!Array.isArray(input)) throw new Error("Expected a Responses item list");
	// The hosted preview cannot coexist with client tools. Only attach video
	// on the turn that read it, so subsequent turns regain the normal tools.
	const lastTurn = input.findLastIndex(
		(item) =>
			item.type !== "function_call_output" &&
			item.type !== "custom_tool_call_output" &&
			item.type !== "configuration_update",
	);
	let inserted = 0;
	for (const { media, index } of recordings) {
		if (media.type === "video" && index <= lastTurn) continue;
		signal?.throwIfAborted();
		let part: RecordingPart;
		if (media.type === "audio") {
			part = { type: "input_audio", audio_url: `data:${media.mimeType};base64,${media.data}` };
		} else {
			const binary = atob(media.data);
			const bytes = new Uint8Array(binary.length);
			for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
			const extension = media.mimeType === "video/quicktime" ? "mov" : media.mimeType.split("/")[1];
			const file = new File([bytes], `clip.${extension}`, { type: media.mimeType });
			const upload = await client.files.create(
				{
					file,
					purpose: "user_data",
					// Also expire abandoned uploads after a crash or a failed DELETE.
					expires_after: { anchor: "created_at", seconds: 3600 },
				},
				{ signal, maxRetries: 0 },
			);
			uploads.push(upload.id);
			part = { type: "input_video_reference", execution: "server", file_id: upload.id };
		}
		input.splice(index + inserted++, 0, { role: "user", content: [part] } as unknown as ResponseInputItem);
	}
	if (uploads.length) {
		const videoTool = { type: "video_read", execution: "server" } as const;
		params.input = input.filter(
			(item) =>
				item.type !== "additional_tools" && item.type !== "tool_search_call" && item.type !== "tool_search_output",
		);
		params.tools = [
			...(params.tools ?? []).filter((tool) => String(tool.type) === "clock"),
			videoTool as unknown as Tool,
		];
		delete params.tool_choice;
	}
}
