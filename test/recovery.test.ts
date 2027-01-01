import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	defineFacet,
	sessionOf,
	type SessionId,
	type WorkspaceId,
	withAbortSignal,
	until,
	type Context,
	RolePlaces,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { WorkerRunnerWraps, SessionAccess, callerKey } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner,
	person,
	ROOT_CONVERSATION,
	testServer,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { folder } from "./plugin.ts";
import { Handoff, Opening, Receipt, Routes, Update } from "../contract.ts";
import { Ledger } from "../jobs.ts";
import { Store } from "../store.ts";

/** Suspend only the next cold worker start, retaining Pi's real runner and delivery methods. */
function controlledStartup() {
	let expected: SessionId | undefined;
	let next: ((id: SessionId) => Promise<void>) | undefined;
	const facet = defineFacet((_host, self) => {
		self.contribute(WorkerRunnerWraps, (inner) => ({
			start: async (address, ctx) => {
				const start = next;
				if (start && (!expected || expected === address.params.session)) {
					next = undefined;
					await start(address.params.session);
				}
				return inner.start(address, ctx);
			},
			stop: (id) => inner.stop(id),
			retry: (id) => inner.retry(id),
			state: () => inner.state(),
			pids: () => inner.pids(),
			remove: (id, ctx) => inner.remove(id, ctx),
			stored: (ctx) => inner.stored(ctx),
			reload: (ctx) => inner.reload(ctx),
		}));
	});
	/** Expose the operation's outcome while its worker is still held at the barrier. */
	async function block<T>(
		attempt: () => Promise<T>,
		during: (session: SessionId, outcome: Promise<{ value: T } | { error: unknown }>) => Promise<void>,
		only?: SessionId,
	) {
		expected = only;
		const entered = Promise.withResolvers<SessionId>(),
			resume = Promise.withResolvers<void>();
		next = async (id) => {
			entered.resolve(id);
			await resume.promise;
		};
		const done = attempt().then(
			(value) => ({ value }),
			(error) => ({ error }),
		);
		try {
			const id = await Promise.race([
				entered.promise,
				done.then((outcome) => {
					throw "error" in outcome ? outcome.error : new Error("No worker was requested");
				}),
			]);
			await during(id, done);
		} finally {
			next = undefined;
			resume.resolve();
		}
		return done;
	}
	return {
		fixture: { name: "test.delay", facet },
		block,
		/** A cancelled operation must stop before the worker can start. */
		async interrupt<T>(attempt: () => Promise<T>, during: (session: SessionId) => Promise<void>, only?: SessionId) {
			const cutoff = AbortSignal.timeout(9000);
			await block(
				attempt,
				async (id, done) => {
					await during(id);
					const outcome = await done;
					assert.ok("error" in outcome, "delivery must stop while the worker remains blocked");
					assert.ok(!cutoff.aborted, "cancellation must precede the ordinary ten-second deadline");
				},
				only,
			);
		},
	};
}

/** Start a fresh Pi and keep only IDs across restarts. */
async function trial(t: TestContext) {
	const gate = controlledStartup();
	let server = await testServer({ plugins: [folder, TEST_MODEL_PROVIDER], facets: [gate.fixture] }, context);
	t.after(async () => {
		await server.close(context);
		assert.deepEqual(server.errors, []);
	});
	let store = await thingsStore(server.host, context);
	const admin = await owner(server, context);
	const by = { kind: admin.kind, person: admin.person };
	const provider = await testModelProvider(server, { workspace: store.pi, by: admin, script: ["Received."] }, context);
	const model = { provider, model: "faux-1", thinking: "off" } as const;
	/** A real project; all of its sessions start on the synthetic model. */
	const project = (name: string, workspace = store.pi) =>
		store.makeWorkspace(
			{ workspace, kind: Project.name, name, input: { folder: ids.folder(server.home), model }, by },
			context,
		);
	/** No worker starts until something tries to deliver or read its transcript. */
	const session = async (name: string, workspace: WorkspaceId) =>
		sessionOf(
			await store.makeWorkspace(
				{ workspace, kind: SessionWorkspace.name, name, input: { shared: true }, by },
				context,
			),
		);
	const source = await session("Review", await project("Kitchen"));
	const garden = await project("Garden");
	const desk = await session("Garden desk", garden);

	/** Wait for a cold worker after the prior input has settled, including any restart-pass work. */
	const cold = async (id: SessionId) => {
		await entries(id, Receipt.kind);
		while ((await server.workers(context))[id]) await new Promise<void>((resolve) => setImmediate(resolve));
	};
	/** A real transcript read after release also ensures a delayed input wasn't delivered. */
	const entries = (id: SessionId, kind: string) =>
		server.host.root(
			async (ctx) => {
				const feed = await ctx.get(AgentConversation, { session: id, conversation: ROOT_CONVERSATION });
				const page = await feed.entries!({ limit: 100, order: "descending" }, ctx);
				return page.items.filter((item) => (item as { kind: string }).kind === kind).length;
			},
			context,
			{ principal: admin },
		);

	const restart = async () => {
		assert.deepEqual(server.errors, []);
		server = await server.restart(context);
		store = await thingsStore(server.host, context);
	};
	return {
		gate,
		get server() {
			return server;
		},
		get store() {
			return store;
		},
		admin,
		by,
		project,
		session,
		source,
		garden,
		desk,
		entries,
		restart,
		cold,
	};
}

// All callers, permissions, storage and deliveries are real. The barrier controls only when the worker starts.
test("revocation and audience expansion while delivery waits on the worker", async (t) => {
	const { gate, server, store, admin, by, source, garden, desk, entries, cold } = await trial(t);
	const sender = await person(server, { name: "Lee", in: [source, garden], role: "participant" }, context);
	const outsider = await person(server, { name: "Jo", in: [source], role: "viewer" }, context);
	const client = await server.client(sender, context);
	/** Configure only as the admin; access to the source alone confers no destination rights. */
	const configure = (action: "designate" | "revoke") =>
		server.host.root(async (ctx) => (await ctx.get(Routes, { session: desk })).configure!({ action }, ctx), context, {
			principal: admin,
		});
	await configure("designate");
	const request = source + ":1";
	const payload = {
		request,
		session: source,
		conversation: ROOT_CONVERSATION,
		entry: 1,
		person: sender.person,
		brief: "Check greenhouse pressure.",
		project: "Garden",
	};
	await server.host.root(async (ctx) => (await ctx.get(Routes, { session: source })).draft!(payload, ctx), context, {
		principal: { kind: "worker", session: source },
	});
	/** Read the sender's current preview. */
	const review = () =>
		client.root(async (ctx) => (await ctx.get(Routes, { session: source })).review!({ request }, ctx), context);
	const { version, readers } = await review();
	assert.equal(readers, 2);
	/** Submit the same review identity on every attempt. */
	const confirm = () =>
		client.root(
			async (ctx) => (await ctx.get(Routes, { session: source })).confirm!({ request, version }, ctx),
			context,
		);
	/** Change an inherited grant, not the person’s direct role on the session. */
	const role = (id: typeof sender.person, role: "participant" | "viewer") =>
		store.setRole(
			{ workspace: garden, party: { kind: "person", person: id }, role, source: { kind: "manual" }, by },
			context,
		);
	/** Inspect the reservation while the page is still awaiting its acknowledgement. */
	const read = () =>
		server.host.root(
			async (ctx) => (await ctx.get(Store, {})).read({ request, session: source, person: sender.person }, ctx),
			context,
		);
	await gate.interrupt(confirm, async (id) => {
		assert.equal(id, desk);
		assert.equal((await read())?.status, "pending");
		await role(sender.person, "viewer");
	});
	assert.equal((await read())?.status, "pending");
	await assert.rejects(confirm());
	await role(sender.person, "participant");
	assert.equal((await review()).version, version);
	assert.equal(await entries(desk, Handoff.kind), 0);
	const agent = { kind: "agent", session: source } as const;
	await cold(desk);
	await gate.interrupt(confirm, async (id) => {
		assert.equal(id, desk);
		await store.setRole({ workspace: desk, party: agent, role: "viewer", source: { kind: "manual" }, by }, context);
	});
	await server.host.root(async (ctx) => {
		const ref = await ctx.get(SessionAccess, {
			session: desk,
			callerKey: callerKey({ kind: "worker", session: source }),
		});
		const access = await until(ref.answer, () => true, ctx);
		assert.ok(access?.ticks.includes("read"));
	}, context);
	await assert.rejects(confirm());
	await store.unsetRole({ workspace: desk, party: agent }, context);
	await cold(desk);
	await gate.interrupt(confirm, async (id) => {
		assert.equal(id, desk);
		await role(outsider.person, "viewer");
	});
	await assert.rejects(confirm());
	assert.equal(await entries(desk, Handoff.kind), 0);
	await store.unsetRole({ workspace: garden, party: { kind: "person", person: outsider.person } }, context);
	assert.equal(await confirm(), "delivered");
	assert.equal(await entries(desk, Handoff.kind), 1);
});

// Drop acknowledgements, stop in-flight calls, and always resume using the original operation identity.
test("interruption leaves one child assignment and one notice at each intended recipient", async (t) => {
	const world = await trial(t);
	const { admin, source, garden, desk, session, project, restart, gate, entries, cold } = world;
	const child = await project("Pumps", garden);
	const other = await session("Existing session", garden);
	const watcher = await person(world.server, { name: "Observer", in: [source], role: "viewer" }, context);
	/** Configure the existing desk with the owner's signed authority. */
	const configure = (action: "designate" | "revoke") =>
		world.server.host.root(
			async (ctx) => (await ctx.get(Routes, { session: desk })).configure!({ action }, ctx),
			context,
			{ principal: admin },
		);
	/** Keep one stable request identity per handoff. */
	const key = (index: number) => source + ":" + index;
	/** Replay a draft from the same worker without rebinding its content. */
	const draft = (index: number, brief = "Check pump") =>
		world.server.host.root(
			async (ctx) => {
				const ref = await ctx.get(Routes, { session: source });
				return ref.draft!(
					{
						session: source,
						request: key(index),
						person: admin.person,
						conversation: ROOT_CONVERSATION,
						entry: 1,
						brief,
						project: "Garden",
					},
					ctx,
				);
			},
			context,
			{ principal: { kind: "worker", session: source } },
		);
	/** Discard the same unused draft across restarts. */
	const cancel = () =>
		world.server.host.root(
			async (ctx) => (await ctx.get(Routes, { session: source })).cancel!({ request: key(4) }, ctx),
			context,
			{ principal: admin },
		);
	/** Read the exact plan as the person who owns this request. */
	const view = (index: number) =>
		world.server.host.root(
			async (ctx) => (await ctx.get(Routes, { session: source })).review!({ request: key(index) }, ctx),
			context,
			{ principal: admin },
		);
	/** Submit the same review identity on every attempt. */
	const confirm = (index: number, version: string) =>
		world.server.host.root(
			async (ctx) => (await ctx.get(Routes, { session: source })).confirm!({ request: key(index), version }, ctx),
			context,
			{ principal: admin },
		);
	/** Inspect the committed binding before releasing the delayed worker. */
	const job = (index: number) =>
		world.server.host.root(async (ctx) => (await ctx.get(Ledger, {})).get({ request: key(index) }, ctx), context);
	/** Run one coordinator choice using the actual worker authority and optional cancellation. */
	const act = (
		index: number,
		action: "options" | "create" | "reuse" | "defer" | "retry",
		target: string,
		scope: Context = context,
	) =>
		world.server.host.root(
			async (ctx) => {
				const ref = await ctx.get(Routes, { session: desk });
				return ref.place!(
					{ conversation: ROOT_CONVERSATION, request: key(index), action, target, name: "Inspect pump" },
					ctx,
				);
			},
			scope,
			{ principal: { kind: "worker", session: desk } },
		);
	// Deliberately discard the write responses before reopening with the original keys.
	await configure("designate");
	await configure("revoke");
	await draft(1);
	await draft(4);
	await cancel();
	await restart();
	await configure("revoke");
	await assert.rejects(view(1));
	await configure("designate");
	const before = await view(1);
	await restart();
	await configure("designate");
	await draft(1, "A duplicate must not replace the approved text");
	assert.equal(await cancel(), "cancelled");
	await assert.rejects(view(4));
	assert.deepEqual(await view(1), before);
	for (const index of [1, 2, 3]) {
		if (index !== 1) await draft(index);
		const { version } = await view(index);
		await confirm(index, version);
	}
	await restart();
	assert.equal(await confirm(1, before.version), "delivered");
	assert.equal(await entries(desk, Handoff.kind), 3);
	const choices = await act(1, "options", "");
	assert.ok(choices.choices?.some((x) => x.kind === "project" && x.id === child));
	assert.ok(choices.choices?.some((x) => x.kind === "session" && x.id === other));
	const createStop = new AbortController();
	await gate.interrupt(
		() => act(1, "create", child, withAbortSignal(createStop.signal, context)),
		async (id) => {
			const saved = await job(1);
			assert.equal(saved?.status, "bound");
			assert.equal(saved.assignment, id);
			assert.equal(saved.parent, child);
			createStop.abort();
		},
	);
	const bound = (await job(1))!;
	await restart();
	const receiptStop = new AbortController();
	// The assignment's own worker is cold too. Start it by reading the actual transcript before blocking the receipt.
	assert.equal(await entries(bound.assignment, Opening.kind), 0);
	await gate.interrupt(
		() => act(1, "create", child, withAbortSignal(receiptStop.signal, context)),
		async (id) => {
			assert.equal(id, source);
			assert.equal((await job(1))?.status, "assigned");
			receiptStop.abort();
		},
		source,
	);
	assert.equal(await entries(bound.assignment, Opening.kind), 1);
	assert.equal((await act(1, "retry", "")).status, "assigned");
	assert.equal((await job(1))?.assignment, bound.assignment);
	await world.server.host.root(
		async (ctx) => {
			const tree = await ctx.get(RolePlaces, {
				under: child,
				kind: SessionWorkspace.name,
				containers: false,
				makes: "",
				activity: false,
			});
			assert.deepEqual(
				(await until(tree.list, () => true, ctx)).rows.map((x) => x.workspace),
				[bound.assignment],
			);
		},
		context,
		{ principal: admin },
	);
	assert.equal(await entries(source, Receipt.kind), 1);
	// An assignment audience that grew after options were listed must not get the brief.
	await world.store.setRole(
		{
			workspace: other,
			party: { kind: "person", person: watcher.person },
			role: "viewer",
			source: { kind: "manual" },
			by: world.by,
		},
		context,
	);
	await assert.rejects(act(2, "reuse", other));
	assert.equal((await job(2))?.status, "waiting");
	await world.store.unsetRole({ workspace: other, party: { kind: "person", person: watcher.person } }, context);
	await gate.interrupt(
		() => act(2, "reuse", other),
		async (id) => {
			assert.equal(id, other);
			assert.equal((await job(2))?.status, "bound");
			await world.store.setRole(
				{
					workspace: other,
					party: { kind: "person", person: watcher.person },
					role: "viewer",
					source: { kind: "manual" },
					by: world.by,
				},
				context,
			);
		},
	);
	assert.equal(await entries(other, Opening.kind), 0);
	await assert.rejects(act(2, "retry", ""));
	await world.store.unsetRole({ workspace: other, party: { kind: "person", person: watcher.person } }, context);
	assert.equal((await act(2, "retry", "")).status, "assigned");
	assert.equal(await entries(other, Opening.kind), 1);
	await restart();
	await cold(source);
	const deferStop = new AbortController();
	await gate.interrupt(
		() => act(3, "defer", "", withAbortSignal(deferStop.signal, context)),
		async (id) => {
			assert.equal(id, source);
			assert.equal((await job(3))?.status, "deferred");
			deferStop.abort();
		},
		source,
	);
	assert.equal((await act(3, "defer", "")).status, "deferred");
	assert.equal(await entries(source, Receipt.kind), 3);
	/** Retry the identical assignment result and sequence. */
	const report = () =>
		world.server.host.root(
			async (ctx) =>
				(await ctx.get(Routes, { session: bound.assignment })).report!(
					{ request: key(1), sequence: 1, conversation: bound.branch, text: "Pump checked.", kind: "result" },
					ctx,
				),
			context,
			{ principal: { kind: "worker", session: bound.assignment } },
		);
	/** Observe the durable delivery state independently of the report call. */
	const latest = () =>
		world.server.host.root(async (ctx) => (await ctx.get(Ledger, {})).latest({ request: key(1) }, ctx), context);
	/** Wait until the persisted delivery attempt has actually finished, not until the report was accepted. */
	async function settled() {
		for (;;) {
			const state = await latest();
			assert.ok(state);
			if (state.delivery !== "pending") return state.delivery;
			await new Promise<void>((resolve) => setImmediate(resolve));
		}
	}
	// Fail only the second recipient by changing the coordinator audience while its worker opens.
	await cold(desk);
	const interrupted = await gate.block(
		async () => {
			assert.equal(await report(), "pending");
			return settled();
		},
		async (id, done) => {
			assert.equal(id, desk);
			assert.equal(await entries(source, Update.kind), 1);
			await world.store.setRole(
				{
					workspace: desk,
					party: { kind: "person", person: watcher.person },
					role: "viewer",
					source: { kind: "manual" },
					by: world.by,
				},
				context,
			);
			assert.deepEqual(await done, { value: "failed" });
		},
		desk,
	);
	assert.deepEqual(interrupted, { value: "failed" });
	assert.equal(await entries(desk, Update.kind), 0);
	await assert.rejects(report());
	await world.store.unsetRole({ workspace: desk, party: { kind: "person", person: watcher.person } }, context);
	await report();
	assert.equal(await settled(), "delivered");
	assert.equal(await entries(source, Update.kind), 1);
	assert.equal(await entries(desk, Update.kind), 1);
});

// The person goes offline after creation. The worker, not the phone connection, owns the placement.
test("a stopped worker times out; the signed client can retry, disconnect after make and reopen the same assignment", async (t) => {
	const world = await trial(t);
	const { admin, source, garden, desk, gate, entries } = world;
	const request = source + ":offline";
	const payload = {
		request,
		person: admin.person,
		session: source,
		conversation: ROOT_CONVERSATION,
		entry: 1,
		brief: "Check pump pressure.",
		project: "Garden",
	};
	const page = await world.server.client(admin, context);
	await page.root(
		async (ctx) => (await ctx.get(Routes, { session: desk })).configure!({ action: "designate" }, ctx),
		context,
	);
	await world.server.host.root(
		async (ctx) => (await ctx.get(Routes, { session: source })).draft!(payload, ctx),
		context,
		{ principal: { kind: "worker", session: source } },
	);
	const review = await page.root(
		async (ctx) => (await ctx.get(Routes, { session: source })).review!({ request }, ctx),
		context,
	);
	/** Submit the same review identity on every attempt. */
	const confirm = () =>
		page.root(
			async (ctx) =>
				(await ctx.get(Routes, { session: source })).confirm!({ request, version: review.version }, ctx),
			context,
		);
	// No intervention: only the plugin's own interactive deadline can end this call before release.
	const lowerBound = AbortSignal.timeout(9000);
	await gate.block(confirm, async (id, done) => {
		assert.equal(id, desk);
		assert.ok("error" in (await done));
	});
	assert.ok(lowerBound.aborted, "deadline fired unexpectedly early");
	const status = await page.root(
		async (ctx) => until((await ctx.get(Routes, { session: source })).requests!, () => true, ctx),
		context,
	);
	assert.equal(status[0]?.status, "pending");
	assert.equal(await confirm(), "delivered");
	assert.equal(await entries(desk, Handoff.kind), 1);
	/** Repeat the coordinator's create operation while the page is disconnected. */
	const create = () =>
		world.server.host.root(
			async (ctx) =>
				(await ctx.get(Routes, { session: desk })).place!(
					{ request, conversation: ROOT_CONVERSATION, action: "create", name: "Pump", target: garden },
					ctx,
				),
			context,
			{ principal: { kind: "worker", session: desk } },
		);
	let saved: SessionId | undefined;
	const outcome = await gate.block(create, async (id) => {
		const job = await world.server.host.root(
			async (ctx) => (await ctx.get(Ledger, {})).get({ request }, ctx),
			context,
		);
		assert.equal(job?.status, "bound");
		assert.equal(job.assignment, id);
		saved = id;
		await page.close(context);
	});
	assert.deepEqual(outcome, { value: { status: "assigned" } });
	assert.equal((await create()).status, "assigned");
	const replacement = await world.server.client(admin, context);
	const reopened = await replacement.root(
		async (ctx) => (await ctx.get(Routes, { session: source })).receipt!({ request }, ctx),
		context,
	);
	assert.equal(reopened.assignment, saved);
	assert.equal(await entries(reopened.assignment!, Opening.kind), 1);
	assert.equal(await entries(source, Receipt.kind), 1);
});
