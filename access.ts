import {
	type Ctx,
	type PiRoamPrincipal,
	type SessionId,
	ShareList,
	type Watchable,
	Workspace,
	type WorkspaceId,
	until,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { callerKey, Gives, RolePersons, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { type AgentThingId, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { rejected } from "./store.ts";
/** The authenticated principal of the page; never taken from the draft. */
export type Person = Extract<PiRoamPrincipal, { kind: "person" }>;
/** The server root lasts for one interactive operation. */
export type Root = Ctx<PiRoamPrincipal>;
/** Read a signal and cancel the operation if its selected value changes before completion. */
export async function guard<T, V>(signal: Watchable<T>, select: (value: T) => V, root: Root, stop: AbortController) {
	const initial = select(await until(signal, () => true, root));
	const lost = () => stop.abort();
	void until(signal, (v) => JSON.stringify(select(v)) !== JSON.stringify(initial), root).then(lost, lost);
	return initial;
}

/** Hold membership, name and visibility until the action finishes. */
export async function place(id: WorkspaceId, actor: PiRoamPrincipal, root: Root, stop: AbortController) {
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
export async function access(session: SessionId, actor: Person, root: Root, stop: AbortController) {
	const ref = await root.get(SessionAccess, { session, callerKey: callerKey(actor) });
	const answer = await guard(ref.answer, (x) => x, root, stop);
	if (!answer?.ticks.includes("send") || !answer.ticks.includes("read")) throw rejected();
	return answer.agentThing as AgentThingId;
}

/** Bind the people and other sessions with transcript Read, including inherited grants. The recipient’s own agents are implicit. */
export async function readers(session: SessionId, root: Root, stop: AbortController) {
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
	const own = await root.get(SessionAccess, { session, callerKey: callerKey({ kind: "worker", session }) });
	const answer = await guard(own.answer, (x) => x, root, stop);
	if (!answer) throw rejected();
	const share = await root.get(ShareList, { workspace: session, thing: answer.agentThing });
	const others = await guard(
		share.list,
		(list) =>
			list.rows
				.flatMap((row) => (row.party.kind === "agent" && row.party.session !== session ? [row.party.session] : []))
				.sort(),
		root,
		stop,
	);
	const agents: SessionId[] = [];
	for (const other of others) {
		const ref = await root.get(SessionAccess, { session, callerKey: callerKey({ kind: "worker", session: other }) });
		if (await guard(ref.answer, (x) => x?.ticks.includes("read"), root, stop)) agents.push(other);
	}
	const persons = allowed.filter((x) => x !== null);
	// Keep the previous fingerprint for routes without outside agents.
	const identity = [...persons, ...agents.map((id) => callerKey({ kind: "worker", session: id }))];
	return { persons, agents, identity };
}

/** A coordinator must still live directly in the opted-in project. */
export async function location(session: SessionId, actor: Person, root: Root, stop: AbortController) {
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
