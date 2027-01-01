import { allow, deny, constant, defineFacet, until } from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { Branch } from "./contract.ts";

export default defineFacet((host) => {
	host.serve(
		Branch,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			return {
				fork: async ({ conversation }, ctx) => {
					const { durable } = (await until(harness, (x) => x !== undefined, ctx))!;
					return durable.commit(async (tx) => {
						const id = conversationId(conversation);
						const [first] = (await tx.scanEntries({ conversationId: id }, 1)).items;
						if (!first) throw new Error("Expected a receipt to fork from");
						return conversationKey(
							(await tx.forkConversation(id, first.id, { ownership: { kind: "ownerless" } })).id,
						);
					}, ctx);
				},
			};
		},
		{ admit: (_, actor) => constant(actor.kind === "server" ? allow({}) : deny("Test server only")) },
	);
});
