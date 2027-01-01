import {
	arr,
	int,
	method,
	obj,
	oneOf,
	PersonId,
	Server,
	SessionId,
	type Static,
	str,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { routing } from "./plugin.ts";

export const Fields = { project: str({ min: 1, max: 200 }), brief: str({ min: 1, max: 4000 }) };
export const Draft = obj(Fields);
export const Origin = { session: SessionId, conversation: ConversationKey, entry: int({ min: 1 }) };
const Key = str({ min: 1, max: 180 });
export const Operation = { request: Key, ...Origin, person: PersonId };
export const Status = oneOf("draft", "cancelled", "pending", "delivered");
/** The review binds an opaque version to everything the person can authorize. */
export const Review = obj({
	version: str(),
	project: str(),
	recipient: str(),
	destination: SessionId,
	readers: int(),
	text: str(),
});
/** The exact fields rendered in both the preview and the coordinator's transcript. */
export type Review = Static<typeof Review>;
/** A committed plugin input; the entry address grants no access. */
export const Handoff = routing.entry<Static<typeof Address> & { text: string }>("brief");
/** Schema for a committed source exchange. */
const Address = obj(Origin);
export const Summary = obj({ request: Key, conversation: ConversationKey, entry: Origin.entry, status: Status });
/** Server actions scoped to one session; worker and person ticks never overlap. */
export const Routes = routing.remote("routes", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { requests: arr(Summary) },
	methods: {
		draft: method(obj({ ...Operation, ...Fields })),
		configure: method(obj({ action: oneOf("designate", "revoke") })),
		setting: method(obj({}), oneOf("here", "other", "none")),
		review: method(obj({ request: Key }), Review),
		confirm: method(obj({ request: Key, version: str({ min: 1, max: 64 }) }), Status),
		cancel: method(obj({ request: Key }), Status),
	},
	ticks: {
		write: { gives: ["draft"] },
		person: { gives: ["requests", "configure", "setting", "review", "confirm", "cancel"] },
	},
});
export const Desk = { project: WorkspaceId, session: SessionId, generation: str() };
