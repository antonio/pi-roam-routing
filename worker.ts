import { obj, contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { conversationKey, inputAuthor, drawnInput } from "@earendil-works/pi-roam/v1/harness";
import { chord, defineExtension, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { Draft, Routes, Placement, Handoff } from "./contract.ts";
import { routing } from "./plugin.ts";

export default defineFacet((host) => {
	contribute(host, routing.id("agent"), (part) => {
		const worker = part.registry(WorkerRuntime);
		part.contribute(HarnessPlugins, [
			defineExtension({
				name: routing.id("drafts"),
				tools: [
					defineTool({
						name: "place_route",
						direct: true,
						scope: "main",
						replay: "safe",
						description:
							"For a Project routing handoff only. Use request from the plugin header (latest for the most recent handoff; here for its project). First call options and judge whether a suitable session already exists. Choose reuse (target=session ID), create (target=project ID, name=short title), defer, or retry. When creating is uncertain only suggest an existing session for the sender to verify. Never execute the brief. Use empty strings for unused target and name.",
						parameters: obj(Placement),
						execute: async (args, api, context) => {
							const session = worker.value.session;
							const request =
								args.request !== "latest"
									? args.request
									: await api.commit(async (tx) => {
											const page = await tx.scanEntries(
												{ conversationId: api.conversationId, order: "descending" },
												100,
											);
											for (const row of page.items) {
												if (Handoff.is(row)) {
													const data = drawnInput(row)?.data;
													if (
														data &&
														typeof data === "object" &&
														"request" in data &&
														typeof data.request === "string"
													)
														return data.request;
												}
												if (inputAuthor(row)) break;
											}
											throw new Error("No current handoff");
										}, context);
							const result = await chord(async (ctx) => {
								const ref = await ctx.get(Routes, { session });
								if (!ref.place) throw new Error("Placement unavailable");
								return ref.place({ ...args, request, conversation: conversationKey(api.conversationId) }, ctx);
							}, context);
							return { output: [{ type: "text", text: JSON.stringify(result) }] };
						},
					}),
					defineTool({
						name: "draft_route",
						direct: true,
						scope: "main",
						replay: "safe",
						description:
							"When a person asks to route work to a project coordinator, draft the minimal brief and relevant evidence only. Give the project name or ID. Ask them to review in Routes. Does not send, grant access or authorize execution.",
						parameters: Draft,
						execute: async (args, api, context) => {
							const origin = await api.commit(async (tx) => {
								const page = await tx.scanEntries(
									{ conversationId: api.conversationId, order: "descending" },
									100,
								);
								for (const row of page.items) {
									const author = inputAuthor(row);
									if (author)
										return author.kind === "person" ? { person: author.person, entry: row.id } : undefined;
								}
							}, context);
							if (!origin) throw new Error("Draft from a recent person's message.");
							const session = worker.value.session;
							const conversation = conversationKey(api.conversationId);
							await chord(async (ctx) => {
								const ref = await ctx.get(Routes, { session });
								if (!ref.draft) throw new Error("Draft unavailable");
								await ref.draft(
									{ ...args, ...origin, session, conversation, request: session + ":" + api.taskId },
									ctx,
								);
							}, context);
							return { output: [{ type: "text", text: "Draft saved. Ask the sender to review in Routes." }] };
						},
					}),
				],
			}),
		]);
	});
});
