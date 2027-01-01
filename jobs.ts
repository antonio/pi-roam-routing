import {
	eq,
	type FacetHost,
	forbidden,
	int,
	method,
	nul,
	obj,
	PersonId,
	type PiRoamPrincipal,
	SessionId,
	type Static,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { Phase } from "./contract.ts";
import { routing } from "./plugin.ts";

const Fields = {
	request: str(),
	revision: int(),
	source: SessionId,
	origin: str<ConversationKey>(),
	person: PersonId,
	desk: SessionId,
	conversation: str<ConversationKey>(),
	project: WorkspaceId,
	generation: str(),
	audience: str(),
	text: str(),
	status: str<Static<typeof Phase>>(),
	parent: WorkspaceId,
	assignment: SessionId,
	branch: str<ConversationKey>(),
	suggestion: SessionId,
};
const Job = obj(Fields);
/** The reservation and its monotonic revision survive worker and server restarts. Empty ids are unbound. */
export type Job = Static<typeof Job>;
const Jobs = routing.table("jobs", {
	version: 1,
	columns: Fields,
	key: ["request"],
	indexes: { source: ["source"], person: ["person"], desk: ["desk"], assignment: ["assignment"] },
});
/** The store is server-only. Compare revisions before creating a session or sending an input. */
export const Ledger = routing.local("ledger", {
	version: 1,
	params: {},
	members: {
		get: method(obj({ request: str() }), union([nul(), Job])),
		put: method(Job, Job),
		forget: method(obj({ session: SessionId })),
		erase: method(obj({ person: PersonId })),
	},
});

/** Only the winner of the transition to creating may call Pi's unkeyed make. */
export function serveLedger(host: FacetHost<PiRoamPrincipal>) {
	host.serve(Ledger, (_, self) => {
		const jobs = self.table(Jobs);
		return {
			get: ({ request }, ctx) => self.tx(async (tx) => (await tx.get(jobs, { request })) ?? null, ctx),
			put: (next, ctx) =>
				self.tx(async (tx) => {
					const prev = await tx.get(jobs, { request: next.request });
					if (!next.revision && prev) return prev;
					if ((prev?.revision ?? 0) !== next.revision) throw forbidden("Placement changed. Retry to read it.");
					const row = { ...next, revision: next.revision + 1 };
					tx.put(jobs, row);
					return row;
				}, ctx),
			forget: ({ session }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(jobs, (x) => eq(x.source, session));
					tx.deleteWhere(jobs, (x) => eq(x.desk, session));
					tx.deleteWhere(jobs, (x) => eq(x.assignment, session));
					return null;
				}, ctx),
			erase: ({ person }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(jobs, (x) => eq(x.person, person));
					return null;
				}, ctx),
		};
	});
}
