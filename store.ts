import {
	and,
	int,
	arr,
	eq,
	type Static,
	type FacetHost,
	forbidden,
	method,
	nul,
	obj,
	oneOf,
	PersonId,
	type PiRoamPrincipal,
	queries,
	query,
	SessionId,
	str,
	union,
	uuidv7,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Desk, Fields, Operation, Status, Summary } from "./contract.ts";
import { routing } from "./plugin.ts";
import { reserve } from "./policy.ts";

const Coordinators = routing.table("coordinators", {
	version: 1,
	columns: Desk,
	key: ["project"],
	indexes: { session: ["session"] },
});
const Columns = {
	...Operation,
	conversation: str<Static<typeof Operation.conversation>>(),
	request: str(),
	entry: int(),
	project: str(),
	brief: str(),
	status: str<Static<typeof Status>>(),
	version: str(),
	destination: str(),
};
const Requests = routing.table("requests", {
	version: 1,
	columns: Columns,
	key: ["request"],
	indexes: { origin: ["session", "person"], target: ["destination"], sender: ["person"] },
});
const Owner = { session: SessionId, person: PersonId };
const Owned = { ...Owner, request: str() };
/** Persistent state shared by the worker and page endpoints. No client can hold it directly. */
export const Store = routing.local("store", {
	version: 1,
	params: {},
	members: {
		list: queries(Summary, { owned: obj(Owner) }),
		desks: method(obj({}), arr(obj(Desk))),
		configure: method(obj({ project: WorkspaceId, session: SessionId, action: oneOf("designate", "revoke") })),
		draft: method(obj({ ...Operation, ...Fields })),
		read: method(obj(Owned), union([obj(Columns), nul()])),
		change: method(
			obj({ ...Owned, version: str(), destination: str(), action: oneOf("confirm", "cancel", "delivered") }),
			Status,
		),
		removePerson: method(obj({ person: PersonId })),
		forget: method(obj({ session: SessionId })),
	},
});

/** Reject stale, unauthorized and unknown requests with the same response. */
export function rejected() {
	return forbidden("Routing rejected. Check access and review again.");
}

/** Serialize decisions before delivery; retain a receipt, not the text, after settlement. */
export function serveStore(host: FacetHost<PiRoamPrincipal>, changed: (project: WorkspaceId) => void) {
	host.serve(Store, (_params, self) => {
		const desks = self.table(Coordinators),
			requests = self.table(Requests);
		return {
			list: self.queries(
				requests,
				{
					reads: ["request", "entry", "conversation", "status"],
					map: ({ request, entry, conversation, status }) => ({ request, entry, conversation, status }),
				},
				{
					owned: ({ session, person }) =>
						query(Requests).where((r) => and(eq(r.session, session), eq(r.person, person))),
				},
			),
			desks: (_, ctx) =>
				self.tx(async (tx) => {
					const result = [];
					for await (const row of tx.rows(desks, query(Coordinators))) result.push(row);
					return result;
				}, ctx),
			configure: ({ session, project, action }, ctx) =>
				self.tx(async (tx) => {
					const prior = await tx.get(desks, { project });
					if (action === "designate") {
						if (prior && prior.session !== session) throw rejected();
						if (!prior) tx.put(desks, { project, session, generation: uuidv7() });
					} else if (prior) {
						if (prior.session !== session) throw rejected();
						changed(project);
						tx.delete(desks, { project });
					}
					return null;
				}, ctx),
			draft: (row, ctx) =>
				self.tx(async (tx) => {
					if (!(await tx.get(requests, { request: row.request })))
						tx.put(requests, { ...row, status: "draft", version: "", destination: "" });
					return null;
				}, ctx),
			read: ({ request, session, person }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(requests, { request });
					return row?.session === session && row.person === person ? row : null;
				}, ctx),
			change: ({ session, person, request, action, version, destination }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(requests, { request });
					if (row?.session !== session || row.person !== person) throw rejected();
					if (action === "delivered") {
						if (row.version !== version || (row.status !== "pending" && row.status !== "delivered"))
							throw rejected();
						tx.update(requests, { request }, { status: "delivered", brief: "", project: "" });
						return "delivered" as const;
					}
					const status = reserve(row.status, row.version, version, action);
					tx.update(
						requests,
						{ request },
						{ status, version, destination, ...(status === "cancelled" ? { brief: "", project: "" } : {}) },
					);
					return status;
				}, ctx),
			removePerson: ({ person }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(requests, (r) => eq(r.person, person));
					return null;
				}, ctx),
			forget: ({ session }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(desks, (r) => eq(r.session, session));
					tx.deleteWhere(requests, (r) => eq(r.session, session));
					tx.deleteWhere(requests, (r) => eq(r.destination, session));
					return null;
				}, ctx),
		};
	});
}
