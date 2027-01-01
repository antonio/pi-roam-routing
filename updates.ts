import {
	type Host,
	type Context,
	type PiRoamPrincipal,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { access, location, place, readers, type Root } from "./access.ts";
import { Update, type Report } from "./contract.ts";
import type { Job } from "./jobs.ts";
import { Store, rejected } from "./store.ts";
import { routing } from "./plugin.ts";

import { Project } from "@earendil-works/pi-roam/v1/coding";
/** Check the grant at report time and again at every persisted delivery attempt. */
export async function checkRoute(job: Job, root: Root, stop: AbortController) {
	const actor = { kind: "person", person: job.person, name: "" } as const;
	const store = await root.get(Store, {});
	if (!(await store.desks({}, root)).some((d) => d.session === job.desk && d.generation === job.generation))
		throw rejected();
	if (
		(await location(job.desk, actor, root, stop)).project !== job.project ||
		(await location(job.assignment, actor, root, stop)).project !== job.parent
	)
		throw rejected();
	for (const session of [job.source, job.desk, job.assignment]) await access(session, actor, root, stop);

	if (JSON.stringify((await readers(job.desk, root, stop)).identity) !== job.audience) throw rejected();
	for (let current = job.parent; current !== job.project; ) {
		const info = await place(current, actor, root, stop);
		if (info.private || info.kind !== Project.name || !info.parent) throw rejected();
		current = info.parent;
	}
}

/** Send only a notice into each shared transcript. The sender reads the update through a fresh access check. */
export async function notify(
	host: Host<PiRoamPrincipal>,
	job: Job,
	event: Pick<Report, "request" | "sequence" | "kind">,
	pending: Map<AbortController, WorkspaceId>,
	ctx: Context,
) {
	const stop = new AbortController();
	const deadline = setTimeout(() => stop.abort(), 10000);
	pending.set(stop, job.project);
	try {
		await host.root(
			async (root) => {
				await checkRoute(job, root, stop);
				for (const [session, conversation] of [
					[job.source, job.origin],
					[job.desk, job.conversation],
				] as const) {
					const control = await root.get(SessionControl, { session });
					await control.send(
						{
							conversation,
							requestId: "update:" + job.request + ":" + event.sequence,
							author: { kind: "plugin", plugin: routing.name, name: "Project routing" },
							text: "Assignment " + event.kind + " available for the sender. No approval granted.",
							entry: { kind: Update.kind, data: event },
						},
						root,
					);
				}
			},
			withAbortSignal(stop.signal, ctx),
		);
	} finally {
		clearTimeout(deadline);
		pending.delete(stop);
		stop.abort();
	}
}
