import { Session, SessionId, plugin, obj, method } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
/** A test-only worker endpoint for making a top-level fork, before switching main via AgentKind. */
export const Branch = plugin("test.branch").remote("fork", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: { fork: method(obj({ conversation: ConversationKey }), ConversationKey) },
});
