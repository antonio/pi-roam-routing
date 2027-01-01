import {
	type Context,
	type Host,
	type PiRoamPrincipal,
	RolePlaces,
	type SessionId,
	sessionOf,
	type Static,
	type WorkspaceId,
	Workspace,
	until,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { AgentKind, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { access, place, location, guard, readers, type Root, type Person } from "./access.ts";
import { type Choice, Opening, Receipt, type Outcome } from "./contract.ts";
import { type Job, Ledger } from "./jobs.ts";
import { routing } from "./plugin.ts";
import { Store, rejected } from "./store.ts";

/** Only a confirmed brief can create a placement record. Retried registration keeps any progress. */
export async function register(
	info: Omit<Job, "revision" | "status" | "assignment" | "parent" | "branch" | "suggestion">,
	root: Root,
) {
	await (await root.get(Ledger, {})).put(
		{
			...info,
			status: "waiting",
			revision: 0,
			assignment: "" as SessionId,
			suggestion: "" as SessionId,
			parent: "" as WorkspaceId,
			branch: "" as ConversationKey,
		},
		root,
	);
}

/** Requests from the person's page read or reconcile. Worker requests are bound to the reviewed conversation. */
type Action =
	| Choice
	| { action: "receipt"; request: string }
	| { action: "recover"; request: string; assignment: SessionId };
/** Interactions have a deadline. The assignment itself has no deadline. */
export async function placement(
	host: Host<PiRoamPrincipal>,
	pending: Map<AbortController, WorkspaceId>,
	principal: PiRoamPrincipal,
	session: SessionId,
	input: Action,
	ctx: Context,
): Promise<Static<typeof Outcome>> {
	const stop = new AbortController();
	const timer = setTimeout(() => stop.abort(), 10000);
	try {
		return await host.root(
			async (root) => {
				const ledger = await root.get(Ledger, {});
				const job = await ledger.get({ request: input.request }, root);
				if (!job) throw rejected();
				const page = principal.kind === "person" && principal.person === job.person && session === job.source;
				if ("conversation" in input) {
					if (
						principal.kind !== "worker" ||
						principal.session !== session ||
						session !== job.desk ||
						input.conversation !== job.conversation
					)
						throw rejected();
				} else if (!page) throw rejected();
				const actor: Person = { kind: "person", person: job.person, name: "" };
				await access(job.source, actor, root, stop);
				if (input.action === "receipt") {
					if (job.assignment) await access(job.assignment, actor, root, stop);
					if (job.suggestion) await access(job.suggestion, actor, root, stop);
					const update = await ledger.latest({ request: job.request }, root);
					return {
						status: job.status,
						...(job.assignment ? { assignment: job.assignment } : {}),
						...(update ? { update } : {}),
						...(job.suggestion ? { suggestion: job.suggestion } : {}),
					};
				}
				pending.set(stop, job.project);
				const desk = await location(job.desk, actor, root, stop);
				const store = await root.get(Store, {});
				if (
					desk.project !== job.project ||
					!(await store.desks({}, root)).some((d) => d.generation === job.generation && d.session === job.desk)
				)
					throw rejected();
				await access(job.desk, actor, root, stop);
				const audience = await readers(job.desk, root, stop);
				if (JSON.stringify(audience.identity) !== job.audience) throw rejected();

				/** Reject unrelated projects and private descendants, even when the sender owns them. */
				async function allowed(id: WorkspaceId) {
					for (let current = id; ; ) {
						const info = await place(current, actor, root, stop);
						if (info.kind !== Project.name) throw rejected();
						if (current === job!.project) return;
						if (info.private || !info.parent) throw rejected();
						current = info.parent;
					}
				}
				/** A candidate must not expand the audience. Pin its current main conversation at binding. */
				async function candidate(id: SessionId) {
					if (!id || id === job!.source || id === job!.desk) throw rejected();
					const target = await location(id, actor, root, stop);
					await allowed(target.project);
					const thing = await access(id, actor, root, stop);
					const participants = await readers(id, root, stop);
					if (participants.identity.some((id) => !audience.identity.includes(id))) throw rejected();
					const agent = await root.get(AgentKind.contract, { workspace: id, thing });
					if (!agent.main) throw rejected();
					const branch = await guard(agent.main, (x) => x, root, stop);
					if (!branch) throw rejected();
					return {
						selected: { branch, parent: target.project, assignment: id },
						count: participants.identity.length,
					};
				}
				if (input.action === "options") {
					// Read under the sender's grant and offer a name only if every coordinator reader can read it.
					const choices: NonNullable<Static<typeof Outcome>["choices"]> = await host.root(
						async (caller) => {
							const tree = await caller.get(RolePlaces, {
								under: job.project,
								kind: "",
								containers: false,
								makes: "",
								activity: false,
							});
							const rows = await until(tree.list, () => true, caller);
							const visible = [];
							for (const row of rows.rows) {
								try {
									if (row.kind === Project.name) {
										await allowed(row.workspace);
										if (row.workspace !== job.project) {
											for (const person of audience.persons)
												await place(row.workspace, { kind: "person", person, name: "" }, root, stop);
											for (const session of audience.agents)
												await place(row.workspace, { kind: "worker", session }, root, stop);
										}
										visible.push({ id: row.workspace, name: row.name, kind: "project" as const });
									} else if (row.kind === SessionWorkspace.name) {
										const shared = await candidate(sessionOf(row.workspace));
										if (shared.count !== audience.identity.length) continue;
										visible.push({ id: row.workspace, name: row.name, kind: "session" as const });
									}
								} catch {
									/* Unavailable choices stay out of the agent's response. */
								}
							}
							return visible;
						},
						root,
						{ principal: actor },
					);
					if (!choices.some((c) => c.id === job.project))
						choices.push({ id: job.project, name: desk.name, kind: "project" });
					return { status: job.status, choices };
				}
				let current = job;
				if (job.status === "waiting") {
					if (input.action === "defer") {
						current = await ledger.put({ ...job, status: "deferred", text: "" }, root);
					} else if (input.action === "reuse") {
						const { selected } = await candidate(input.target as SessionId);
						current = await ledger.put({ ...job, ...selected, status: "bound" }, root);
					} else if (input.action === "create") {
						const parent = input.target === "here" ? job.project : (input.target as WorkspaceId);
						await allowed(parent);
						if (!input.name.trim()) throw rejected();
						current = await host.root(
							async (signed) => {
								const workspace = await signed.get(Workspace, { workspace: parent });
								if (
									!workspace.makeWorkspace ||
									!(await until(workspace.makes!, () => true, signed)).includes(SessionWorkspace.name)
								)
									throw rejected();
								const reserved = await ledger.put({ ...job, parent, status: "creating" }, root);
								const result = await workspace.makeWorkspace(
									{ kind: SessionWorkspace.name, name: input.name, input: { shared: false } },
									signed,
								);
								// Record the returned ID before any other await. Never repeat make after an ambiguous commit.
								return ledger.put(
									{ ...reserved, assignment: sessionOf(result.workspace), status: "bound" },
									root,
								);
							},
							root,
							{ principal: actor },
						);
					} else throw rejected();
				} else if (job.status === "creating") {
					if (input.action === "suggest") {
						const { selected } = await candidate(input.target as SessionId);
						if (selected.parent !== job.parent) throw rejected();
						await ledger.put({ ...job, suggestion: selected.assignment }, root);
						return { status: "creating" };
					}
					if (input.action !== "recover") return { status: "creating" };
					const { selected } = await candidate(input.assignment);
					if (selected.parent !== job.parent) throw rejected();
					current = await ledger.put({ ...job, ...selected, status: "bound", suggestion: "" as SessionId }, root);
				}
				const author = { kind: "plugin", plugin: routing.name, name: "Project routing" } as const;
				if (current.status === "bound") {
					const { selected } = await candidate(current.assignment);
					if (selected.parent !== current.parent) throw rejected();
					if (!current.branch) current = await ledger.put({ ...current, branch: selected.branch }, root);
					const text =
						"Assignment " +
						job.request +
						" — for triage only; no execution approval. Call report_route with a question or final result.\n" +
						current.text.slice(current.text.indexOf("\n") + 1);
					await (await root.get(SessionControl, { session: current.assignment })).send(
						{
							conversation: current.branch,
							requestId: "assignment:" + job.request,
							text,
							entry: { kind: Opening.kind, data: { request: job.request, text } },
							author,
						},
						root,
					);
					current = await ledger.put({ ...current, status: "assigned", text: "" }, root);
				}
				if (current.status !== "assigned" && current.status !== "deferred") throw rejected();
				await (await root.get(SessionControl, { session: job.source })).send(
					{
						conversation: job.origin,
						requestId: "receipt:" + job.request,
						text: "Routing: " + current.status + ". Check Routes. No action authorized.",
						author,
						entry: { kind: Receipt.kind, data: { request: job.request, status: current.status } },
					},
					root,
				);
				return { status: current.status };
			},
			withAbortSignal(stop.signal, ctx),
		);
	} finally {
		clearTimeout(timer);
		pending.delete(stop);
		stop.abort();
	}
}
