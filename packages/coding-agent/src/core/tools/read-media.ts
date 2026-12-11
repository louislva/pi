import { extname } from "node:path";
import type { ToolMedia } from "@earendil-works/pi-ai";
import { mediaTransport } from "@earendil-works/pi-ai/utils/tool-media";
import type { ExtensionContext } from "../extensions/types.ts";
import type { ReadOperations } from "./read.ts";

const types = new Map([
	[".wav", "audio/wav"],
	[".mp3", "audio/mpeg"],
	[".m4a", "audio/mp4"],
	[".ogg", "audio/ogg"],
	[".oga", "audio/ogg"],
	[".flac", "audio/flac"],
	[".aac", "audio/aac"],
	[".mp4", "video/mp4"],
	[".m4v", "video/mp4"],
	[".mov", "video/quicktime"],
	[".webm", "video/webm"],
	[".avi", "video/x-msvideo"],
	[".mpeg", "video/mpeg"],
	[".mpg", "video/mpeg"],
]);

// Bound both the inline request and the immutable snapshot in the JSONL transcript.
const MAX_BYTES = 32 * 1024 * 1024;

export async function readMedia(
	path: string,
	ops: ReadOperations,
	ctx: ExtensionContext | undefined,
	signal?: AbortSignal,
): Promise<ToolMedia | undefined> {
	const mimeType = types.get(extname(path).toLowerCase());
	if (!mimeType) return undefined;
	const model = ctx?.model;
	if (!model) throw new Error("Native media read needs a selected model. Use the direct read tool in a session.");
	const transport = mediaTransport(model);
	if (!transport)
		throw new Error(`Native audio/video read is unavailable for ${model.provider}/${model.id}. No media sent.`);
	if (transport === "astra") {
		if (ctx.modelRegistry.isUsingOAuth(model) && !ctx.modelRegistry.hasOpenAIMediaKey()) {
			throw new Error(
				"ChatGPT sign-in alone cannot read recordings. Configure an openai-media API key. No media sent.",
			);
		}
		if (
			!["audio/wav", "audio/mpeg", "audio/mp4", "audio/ogg", "video/mp4", "video/quicktime", "video/webm"].includes(
				mimeType,
			)
		) {
			throw new Error(`Unsupported Astra media format: ${mimeType}. Use WAV, MP3, M4A, OGG, MP4, MOV or WebM.`);
		}
	}
	const chunks: Uint8Array[] = [];
	let size = 0;
	const source = ops.createReadStream ? ops.createReadStream(path, { signal }) : [await ops.readFile(path)];
	for await (const chunk of source) {
		signal?.throwIfAborted();
		size += chunk.byteLength;
		if (size > MAX_BYTES) throw new Error("Native media read limit is 32 MiB per file. Supply a smaller clip.");
		chunks.push(chunk);
	}
	if (!size) throw new Error("Media file is empty.");
	return {
		type: mimeType.startsWith("video/") ? "video" : "audio",
		mimeType,
		data: Buffer.concat(chunks, size).toString("base64"),
		provider: model.provider,
	};
}
