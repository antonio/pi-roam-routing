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
import { Phase, Latest, Report, Delivery } from "./contract.ts";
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
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { notify } from "./updates.ts";
const Updates = routing.table("updates", {
	version: 1,
	key: ["request"],
	columns: {
		request: str(),
		sequence: int(),
		text: str(),
		kind: str<Static<typeof Latest>["kind"]>(),
		delivery: str<Static<typeof Delivery>>(),
		source: SessionId,
		desk: SessionId,
		assignment: SessionId,
		person: PersonId,
	},
	indexes: { source: ["source"], desk: ["desk"], assignment: ["assignment"], person: ["person"] },
});
const Notify = routing.job("notify", {
	version: 1,
	args: obj({ request: str(), sequence: int() }),
	result: obj({}),
	persist: { resume: "rerun" },
});
/** The store is server-only. Compare revisions before creating a session or sending an input. */
export const Ledger = routing.local("ledger", {
	version: 1,
	params: {},
	members: {
		submit: method(Report, Delivery),
		latest: method(obj({ request: str() }), union([Latest, nul()])),
		get: method(obj({ request: str() }), union([nul(), Job])),
		put: method(Job, Job),
		forget: method(obj({ session: SessionId })),
		erase: method(obj({ person: PersonId })),
	},
});

/** Only the winner of the transition to creating may call Pi's unkeyed make. */
export function serveLedger(host: FacetHost<PiRoamPrincipal>, pending: Map<AbortController, WorkspaceId>) {
	host.serve(Ledger, (_, self) => {
		const jobs = self.table(Jobs);
		const runtime = self.registry(ServerRuntime);
		const updates = self.table(Updates);
		const send = self.job(Notify, {
			run: async ({ request, sequence }, ctx) => {
				const job = await self.tx((tx) => tx.get(jobs, { request }), ctx);
				const item = await self.tx((tx) => tx.get(updates, { request }), ctx);
				if (!job || !item || item.sequence !== sequence || item.delivery !== "pending") return {};
				let delivery: "delivered" | "failed" = "failed";
				try {
					await notify(runtime.value.host, job, { request, sequence, kind: item.kind }, pending, ctx);
					delivery = "delivered";
				} catch {
					// A failed attempt stays visible; only an explicit retry starts another.
				}
				await self.tx(async (tx) => {
					const row = await tx.get(updates, { request });
					if (row?.sequence === sequence) tx.update(updates, { request }, { delivery });
				}, ctx);
				return {};
			},
		});
		return {
			latest: ({ request }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(updates, { request });
					if (!row) return null;
					const { sequence, text, kind, delivery } = row;
					return { request, sequence, text, kind, delivery };
				}, ctx),
			submit: ({ request, sequence, kind, text, conversation }, ctx) =>
				self.tx(async (tx) => {
					const job = await tx.get(jobs, { request });
					if (job?.status !== "assigned" || job.branch !== conversation) throw forbidden("Not assigned");
					const prev = await tx.get(updates, { request });
					if (prev?.sequence === sequence) {
						if (prev.kind !== kind || prev.text !== text) throw forbidden("Report changed");
						if (prev.delivery !== "failed") return prev.delivery;
					} else if (
						sequence !== (prev?.sequence ?? 0) + 1 ||
						(prev && (prev.kind === "result" || prev.delivery !== "delivered"))
					)
						throw forbidden("Report out of order");
					const { source, desk, assignment, person } = job;
					tx.put(updates, {
						source,
						desk,
						assignment,
						person,
						request,
						sequence,
						text,
						kind,
						delivery: "pending",
					});
					tx.start(send, { request, sequence }, { key: request + ":" + sequence });
					return "pending" as const;
				}, ctx),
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
					tx.deleteWhere(updates, (x) => eq(x.source, session));
					tx.deleteWhere(updates, (x) => eq(x.desk, session));
					tx.deleteWhere(updates, (x) => eq(x.assignment, session));
					tx.deleteWhere(jobs, (x) => eq(x.source, session));
					tx.deleteWhere(jobs, (x) => eq(x.desk, session));
					tx.deleteWhere(jobs, (x) => eq(x.assignment, session));
					return null;
				}, ctx),
			erase: ({ person }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(updates, (x) => eq(x.person, person));
					tx.deleteWhere(jobs, (x) => eq(x.person, person));
					return null;
				}, ctx),
		};
	});
}
