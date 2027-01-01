import {
	type Ctx,
	type PiRoamPrincipal,
	type SessionId,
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
export async function place(id: WorkspaceId, actor: Person, root: Root, stop: AbortController) {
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

/** Freeze the actual set of people who can read the recipient transcript, including inherited roles. */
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
	return allowed.filter((x) => x !== null);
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
