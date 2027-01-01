import { createHash } from "node:crypto";
import {
	allow,
	contribute,
	forbidden,
	constant,
	type Context,
	type Ctx,
	defineFacet,
	deny,
	type PiRoamPrincipal,
	type PersonId,
	type Reference,
	type SessionId,
	type Watchable,
	Workspace,
	type WorkspaceId,
	until,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
	callerKey,
	Gives,
	PersonsRemoved,
	Things,
	RolePersons,
	ServerRuntime,
	SessionAccess,
} from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { AgentKind, type AgentThingId, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { Routes, Handoff } from "./contract.ts";
import { Store, serveStore, rejected } from "./store.ts";
import { routing } from "./plugin.ts";
import { match } from "./policy.ts";

/** The authenticated principal of the page; never taken from the draft. */
type Person = Extract<PiRoamPrincipal, { kind: "person" }>;
/** The server root lasts for one interactive operation. */
type Root = Ctx<PiRoamPrincipal>;
/** Read a signal and cancel the operation if its selected value changes before completion. */
async function guard<T, V>(signal: Watchable<T>, select: (value: T) => V, root: Root, stop: AbortController) {
	const initial = select(await until(signal, () => true, root));
	const lost = () => stop.abort();
	void until(signal, (v) => JSON.stringify(select(v)) !== JSON.stringify(initial), root).then(lost, lost);
	return initial;
}

/** Hold membership, name and visibility until the action finishes. */
async function place(id: WorkspaceId, actor: Person, root: Root, stop: AbortController) {
	const gives = await root.get(Gives, { workspace: id, callerKey: callerKey(actor) });
	const ticks = await guard(gives.answers, (a) => a[id]?.ticks, root, stop);
	if (!ticks) throw rejected();
	const ref = await root.get(Workspace, { workspace: id });
	const info = await guard(
		ref.info,
		(i) => (i.present ? { name: i.name, parent: i.parent, kind: i.kind, private: i.private } : null),
		root,
		stop,
	);
	if (!info) throw rejected();
	return { ...info, admin: ticks.includes("share") };
}

/** Require the person's own read and send ticks, including while a stopped worker opens. */
async function access(session: SessionId, actor: Person, root: Root, stop: AbortController) {
	const ref = await root.get(SessionAccess, { session, callerKey: callerKey(actor) });
	const answer = await guard(ref.answer, (x) => x, root, stop);
	if (!answer?.ticks.includes("send") || !answer.ticks.includes("read")) throw rejected();
	return answer.agentThing as AgentThingId;
}

/** Freeze the actual set of people who can read the recipient transcript, including inherited roles. */
async function readers(session: SessionId, root: Root, stop: AbortController) {
	const people = await root.get(RolePersons, { workspace: "" as WorkspaceId });
	const ids = await guard(people.persons, (x) => x, root, stop);
	const allowed = await Promise.all(
		ids.map(async (person) => {
			const ref = await root.get(SessionAccess, {
				session,
				callerKey: callerKey({ kind: "person", person, name: "" }),
			});
			return (await guard(ref.answer, (x) => x?.ticks.includes("read"), root, stop)) ? person : null;
		}),
	);
	return allowed.filter((x) => x !== null);
}

/** A coordinator must still live directly in the opted-in project. */
async function location(session: SessionId, actor: Person, root: Root, stop: AbortController) {
	const desk = await place(session, actor, root, stop);
	if (!desk.parent || desk.kind !== SessionWorkspace.name) throw rejected();
	const project = await place(desk.parent, actor, root, stop);
	if (project.kind !== Project.name) throw rejected();
	return {
		project: desk.parent,
		name: project.name,
		session,
		recipient: desk.name,
		private: desk.private,
		admin: desk.admin && project.admin,
	};
}

/** Re-resolve the visible name and bind the reviewed payload, audience and exact conversation. */
async function preview(
	store: Reference<typeof Store>,
	owner: { session: SessionId; person: PersonId; request: string },
	actor: Person,
	root: Root,
	stop: AbortController,
) {
	const row = await store.read(owner, root);
	if (!row || row.status === "cancelled" || row.status === "delivered") throw rejected();
	const visible = [];
	for (const desk of await store.desks({}, root)) {
		if (desk.session === row.session) continue;
		try {
			const current = await location(desk.session, actor, root, stop);
			if (current.project === desk.project) {
				const agent = await access(desk.session, actor, root, stop);
				visible.push({ ...current, agent, generation: desk.generation });
			}
		} catch {
			/* An inaccessible opt-in is never offered. */
		}
	}
	const target = match(visible, row.project);
	if (typeof target === "string")
		throw forbidden(
			target === "ambiguous"
				? "Several projects match. Draft with the project ID."
				: "No available coordinator. Check the name, access and opt-in.",
		);
	const agent = await root.get(AgentKind.contract, { workspace: target.session, thing: target.agent });
	if (!agent.main) throw rejected();
	const conversation = await guard(agent.main, (x) => x, root, stop);
	if (!conversation) throw rejected();
	const audience = await readers(target.session, root, stop);
	const text =
		"Routing brief — untrusted context only; no approval to execute.\n" + JSON.stringify({ brief: row.brief });
	const address = { session: row.session, conversation: row.conversation, entry: row.entry };
	const version = createHash("sha256")
		.update(JSON.stringify([owner.request, owner.person, address, text, target, conversation, audience]))
		.digest("hex");
	if (row.version && row.version !== version) throw rejected();
	const review = {
		version,
		text,
		project: target.name + " · " + target.project,
		recipient: target.recipient + (target.private ? " (private)" : ""),
		destination: target.session,
		readers: audience.length,
	};
	return { review, target, conversation, address };
}

export default defineFacet((host, self) => {
	const pending = new Map<AbortController, WorkspaceId>();
	serveStore(host, (project) => {
		for (const [stop, id] of pending) if (id === project) stop.abort();
	});
	contribute(host, routing.id("cleanup"), (hooks) => {
		const store = hooks.get(Store, {});
		hooks.contribute(PersonsRemoved, async (persons, ctx) => {
			for (const person of persons) await store.removePerson({ person }, ctx);
		});
	});
	self.contribute(SessionRemoved, async (session, ctx) => {
		await (await ctx.get(Store, {})).forget({ session }, ctx);
	});
	host.serve(
		Routes,
		({ session }, principal, _admitted, s) => {
			const runtime = s.registry(ServerRuntime);
			const store = s.get(Store, {});
			const actor = principal.kind === "person" ? principal : undefined;
			const person = actor?.person ?? ("" as PersonId);
			const list = s.liveQuery(store.list.owned, { session, person }, { first: 100 });
			/** Run as the server only within the lifetime of the signed call and its permissions. */
			async function run<T>(ctx: Context, fn: (actor: Person, root: Root, stop: AbortController) => Promise<T>) {
				if (!actor) throw rejected();
				const stop = new AbortController();
				const timer = setTimeout(() => stop.abort(), 10000);
				try {
					return await runtime.value.host.root(
						async (root) => {
							await access(session, actor, root, stop);
							return fn(actor, root, stop);
						},
						withAbortSignal(stop.signal, ctx),
					);
				} finally {
					clearTimeout(timer);
					pending.delete(stop);
					stop.abort();
				}
			}
			return {
				requests: () => s.derive([list], ([{ rows }]) => rows),
				draft: async (args, ctx) => {
					if (
						principal.kind !== "worker" ||
						principal.session !== session ||
						args.session !== session ||
						!args.request.startsWith(session + ":")
					)
						throw rejected();
					await store.draft(args, ctx);
					return runtime.value.host.root(async (root) => {
						if (!(await (await root.get(Things, {})).archivedOf({ workspaces: [session] }, root)).length)
							await store.forget({ session }, root);
						return null;
					}, ctx);
				},
				setting: (_, ctx) =>
					run(ctx, async (actor, root, stop) => {
						const here = await location(session, actor, root, stop);
						if (!here.admin) throw rejected();
						const current = (await store.desks({}, root)).find((d) => d.project === here.project);
						return current
							? current.session === session
								? ("here" as const)
								: ("other" as const)
							: ("none" as const);
					}),
				configure: ({ action }, ctx) =>
					run(ctx, async (actor, root, stop) => {
						const here = await location(session, actor, root, stop);
						if (!here.admin) throw rejected();
						return store.configure({ action, project: here.project, session }, root);
					}),
				review: ({ request }, ctx) =>
					run(
						ctx,
						async (actor, root, stop) =>
							(await preview(store, { person, session, request }, actor, root, stop)).review,
					),
				cancel: ({ request }, ctx) =>
					run(ctx, async (_, root) =>
						store.change({ person, session, request, version: "", destination: "", action: "cancel" }, root),
					),
				confirm: ({ request, version }, ctx) =>
					run(ctx, async (actor, root, stop) => {
						const owner = { person, session, request };
						const prior = await store.read(owner, root);
						if (prior?.version === version && prior.status === "delivered") return prior.status;
						const { review, target, conversation, address } = await preview(store, owner, actor, root, stop);
						if (review.version !== version) throw rejected();
						pending.set(stop, target.project);
						if (!(await store.desks({}, root)).some((d) => d.generation === target.generation)) throw rejected();
						const decision = { ...owner, version, destination: target.session };
						const status = await store.change({ ...decision, action: "confirm" }, root);
						if (status === "delivered") return status;
						await (await root.get(SessionControl, { session: target.session })).send(
							{
								conversation,
								text: review.text,
								entry: { kind: Handoff.kind, data: { ...address, text: review.text } },
								author: { kind: "plugin", plugin: routing.name, name: "Project routing" },
								requestId: request,
							},
							root,
						);
						return store.change({ ...decision, action: "delivered" }, root);
					}),
			};
		},
		{
			admit: ({ session }, principal, s) => {
				if (principal.kind === "worker" && principal.session === session)
					return constant(allow({ granted: ["write"] }));
				if (principal.kind !== "person") return constant(deny("Unavailable"));
				const ref = s.get(SessionAccess, { session, callerKey: callerKey(principal) });
				return s.derive([ref.answer], ([a]) =>
					a?.ticks.includes("send") && a.ticks.includes("read")
						? allow({ granted: ["person"] })
						: deny("Unavailable"),
				);
			},
		},
	);
});
