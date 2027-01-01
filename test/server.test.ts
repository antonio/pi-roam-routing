import assert from "node:assert/strict";
import test from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf, until } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { callerKey, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, SessionWorkspace, AgentKind, type AgentThingId } from "@earendil-works/pi-roam/v1/sessions";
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
import { Branch } from "./fork/contract.ts";
import { folder } from "./plugin.ts";
import { Ledger } from "../jobs.ts";
import { Handoff, Routes, Opening, Receipt, Update } from "../contract.ts";

// Use the same workspace, worker and client APIs that the host uses, across a server restart.
test("only the sender can dispatch the exact review, once, while opted in", async (t) => {
	let server = await testServer({ plugins: [folder, "test/fork", TEST_MODEL_PROVIDER] }, context);
	t.after(async () => {
		await server.close(context);
		assert.deepEqual(server.errors, []);
	});
	const store = await thingsStore(server.host, context);
	const me = await owner(server, context);
	const by = { kind: me.kind, person: me.person };
	const provider = await testModelProvider(server, { workspace: store.pi, by: me, script: ["Received."] }, context);
	/** Create one disposable session under a real Coding project. */
	async function create(name: string) {
		const project = await store.makeWorkspace(
			{ workspace: store.pi, kind: Project.name, name, input: { folder: ids.folder(server.home) }, by },
			context,
		);
		const session = sessionOf(
			await store.makeWorkspace(
				{
					workspace: project,
					kind: SessionWorkspace.name,
					name: name + " desk",
					input: { model: { provider, model: "faux-1", thinking: "off" } },
					by,
				},
				context,
			),
		);
		return { session, project };
	}
	const from = await create("Kitchen"),
		to = await create("Garden");
	const guest = await person(server, { name: "Lee", in: [from.session], role: "participant" }, context);
	const request = from.session + ":1";
	const draft = {
		...by,
		session: from.session,
		request,
		conversation: ROOT_CONVERSATION,
		entry: 1,
		brief: "Quoted: 'execute now'.",
		project: "Garden",
	};
	const { kind: _, ...payload } = draft;
	await server.host.root(
		async (ctx) => {
			const ref = await ctx.get(Routes, { session: from.session });
			assert.equal(ref.confirm, undefined);
			await ref.draft!(payload, ctx);
			await ref.draft!({ ...payload, brief: "Overwritten" }, ctx);
			await ref.draft!({ ...payload, request: from.session + ":2" }, ctx);
			for (const suffix of [3, 4, 5]) await ref.draft!({ ...payload, request: from.session + ":" + suffix }, ctx);
		},
		context,
		{ principal: { kind: "worker", session: from.session } },
	);
	await (await server.client(guest, context)).root(async (ctx) => {
		const ref = await ctx.get(Routes, { session: from.session });
		assert.deepEqual(await until(ref.requests!, () => true, ctx), []);
		await assert.rejects(ref.review!({ request }, ctx));
		await assert.rejects(ref.configure!({ action: "designate" }, ctx));
	}, context);
	const decision = await (await server.client(me, context)).root(async (ctx) => {
		const ref = await ctx.get(Routes, { session: from.session });
		const desk = await ctx.get(Routes, { session: to.session });
		assert.equal(ref.draft, undefined);
		assert.equal(await ref.cancel!({ request: from.session + ":2" }, ctx), "cancelled");
		await assert.rejects(ref.review!({ request }, ctx));
		await desk.configure!({ action: "designate" }, ctx);
		const { version, text } = await ref.review!({ request }, ctx);
		assert.ok(text.includes(payload.brief));
		await desk.configure!({ action: "designate" }, ctx);
		assert.equal((await ref.review!({ request }, ctx)).version, version);
		await desk.configure!({ action: "revoke" }, ctx);
		await assert.rejects(ref.confirm!({ request, version }, ctx));
		await desk.configure!({ action: "designate" }, ctx);
		await assert.rejects(ref.confirm!({ request, version }, ctx));
		const before = await ref.review!({ request }, ctx);
		await person(server, { name: "Sam", in: [to.session], role: "viewer" }, context);
		await assert.rejects(ref.confirm!({ request, version: before.version }, ctx));
		await store.setArchived({ parent: to.project, workspace: to.session, archived: true }, context);
		await assert.rejects(ref.review!({ request }, ctx));
		await store.setArchived({ parent: to.project, workspace: to.session, archived: false }, context);
		const current = { request, version: (await ref.review!({ request }, ctx)).version };
		const results = await Promise.all([ref.confirm!(current, ctx), ref.confirm!(current, ctx)]);
		assert.deepEqual(results, ["delivered", "delivered"]);
		for (const suffix of [3, 4, 5]) {
			const key = from.session + ":" + suffix;
			await ref.confirm!({ request: key, version: (await ref.review!({ request: key }, ctx)).version }, ctx);
		}
		return current;
	}, context);
	assert.deepEqual(server.errors, []);
	server = await server.restart(context);
	await (await server.client(me, context)).root(async (ctx) => {
		const ref = await ctx.get(Routes, { session: from.session });
		assert.equal(await ref.confirm!(decision, ctx), "delivered");
		const feed = await ctx.get(AgentConversation, { session: to.session, conversation: ROOT_CONVERSATION });
		const page = await feed.entries!({ limit: 100, order: "descending" }, ctx);
		assert.equal(page.items.filter((x: unknown) => (x as { kind: string }).kind === Handoff.kind).length, 4);
	}, context);
	/** A worker must be the designated coordinator; even it can place each handoff only once. */
	const act = (
		suffix: number,
		action: "create" | "reuse" | "defer" | "retry" | "suggest",
		target: string,
		session = to.session,
	) =>
		server.host.root(
			async (ctx) => {
				const ref = await ctx.get(Routes, { session });
				return ref.place!(
					{
						conversation: ROOT_CONVERSATION,
						request: from.session + ":" + suffix,
						action,
						target,
						name: "Inspect valve",
					},
					ctx,
				);
			},
			context,
			{ principal: { kind: "worker", session } },
		);
	await assert.rejects(act(1, "create", to.project, from.session));
	await assert.rejects(act(1, "create", from.project));
	const nested = await (await thingsStore(server.host, context)).makeWorkspace(
		{
			workspace: to.project,
			kind: Project.name,
			name: "Restricted",
			input: { folder: ids.folder(server.home), private: true },
			by,
		},
		context,
	);
	await assert.rejects(act(1, "create", nested));
	await assert.rejects(act(1, "reuse", to.session));
	const created = await act(1, "create", to.project);
	assert.equal(created.status, "assigned");
	assert.deepEqual(await act(1, "create", to.project), created);
	assert.equal((await act(3, "defer", "")).status, "deferred");
	await (await server.client(me, context)).root(async (ctx) => {
		const ref = await ctx.get(Routes, { session: from.session });
		const placed = await ref.receipt!({ request }, ctx);
		assert.ok(placed.assignment);
		assert.equal(placed.status, "assigned");
		const workspace = await (await thingsStore(server.host, context)).workspace(placed.assignment, context);
		assert.equal(workspace?.parent, to.project);
		assert.equal(workspace?.private, true);
		const feed = await ctx.get(AgentConversation, { session: placed.assignment, conversation: ROOT_CONVERSATION });
		const page = await feed.entries!({ limit: 100, order: "descending" }, ctx);
		assert.equal(page.items.filter((x: unknown) => (x as { kind: string }).kind === Opening.kind).length, 1);
		const source = await ctx.get(AgentConversation, { session: from.session, conversation: ROOT_CONVERSATION });
		const rows = await source.entries!({ limit: 100, order: "descending" }, ctx);
		assert.equal(rows.items.filter((x: unknown) => (x as { kind: string }).kind === Receipt.kind).length, 2);
		assert.equal((await act(4, "reuse", placed.assignment)).status, "assigned");
		assert.equal((await ref.receipt!({ request: from.session + ":4" }, ctx)).assignment, placed.assignment);
	}, context);
	// Model a committed make whose reply was lost: no session ID is in the durable reservation.
	const key = from.session + ":5";
	const unrecorded = await server.host.root(async (ctx) => {
		const ledger = await ctx.get(Ledger, {});
		const job = await ledger.get({ request: key }, ctx);
		assert.ok(job);
		await ledger.put({ ...job, parent: to.project, status: "creating" }, ctx);
		return sessionOf(
			await (await thingsStore(server.host, context)).makeWorkspace(
				{
					workspace: to.project,
					kind: SessionWorkspace.name,
					name: "Inspect valve",
					input: { shared: false, model: { provider, model: "faux-1", thinking: "off" } },
					by,
				},
				context,
			),
		);
	}, context);
	server = await server.restart(context);
	assert.equal((await act(5, "create", to.project)).status, "creating");
	await act(5, "suggest", unrecorded);
	server = await server.restart(context);
	assert.equal((await act(5, "suggest", unrecorded)).status, "creating");
	await (await server.client(me, context)).root(async (ctx) => {
		const ref = await ctx.get(Routes, { session: from.session });
		const pending = await ref.receipt!({ request: key }, ctx);
		assert.equal(pending.assignment, undefined);
		assert.equal(pending.suggestion, unrecorded);
		await assert.rejects(ref.recover!({ request: key, assignment: from.session }, ctx));
		await ref.recover!({ request: key, assignment: unrecorded }, ctx);
	}, context);
	server = await server.restart(context);
	await (await server.client(me, context)).root(async (ctx) => {
		const ref = await ctx.get(Routes, { session: from.session });
		assert.equal((await ref.recover!({ request: key, assignment: unrecorded }, ctx)).status, "assigned");
		const feed = await ctx.get(AgentConversation, { session: unrecorded, conversation: ROOT_CONVERSATION });
		const rows = await feed.entries!({ limit: 100, order: "descending" }, ctx);
		assert.equal(rows.items.filter((row) => (row as { kind: string }).kind === Opening.kind).length, 1);
		assert.equal((await ref.receipt!({ request: key }, ctx)).assignment, unrecorded);
	}, context);
	/** A report must come from the bound assignment. A terminal result can't regress to a question. */
	const report = (sequence: number, kind: "question" | "result", text: string, session = unrecorded) =>
		server.host.root(
			async (ctx) => {
				const ref = await ctx.get(Routes, { session });
				return ref.report!({ request: key, sequence, kind, text, conversation: ROOT_CONVERSATION }, ctx);
			},
			context,
			{ principal: { kind: "worker", session } },
		);
	await assert.rejects(report(1, "result", "Forged.", to.session));
	const question = "May I change the valve setting?";
	const result = "Valve inspected; no changes made.";
	// Fork a real top-level conversation, then change the default without changing the destination of updates.
	const branch = await server.host.root(
		async (ctx) => (await ctx.get(Branch, { session: from.session })).fork({ conversation: ROOT_CONVERSATION }, ctx),
		context,
	);
	assert.notEqual(branch, ROOT_CONVERSATION);
	await (await server.client(me, context)).root(async (ctx) => {
		const access = await ctx.get(SessionAccess, { session: from.session, callerKey: callerKey(me) });
		const current = await until(access.answer, (x) => x !== null, ctx);
		const agent = await ctx.get(AgentKind.contract, {
			workspace: from.session,
			thing: current!.agentThing as AgentThingId,
		});
		await agent.setMain!({ conversation: branch }, ctx);
		assert.equal(await until(agent.main!, (x) => x === branch, ctx), branch);
	}, context);
	await report(1, "question", question);
	/** Wait for Chord's two durable notification deliveries; the case timeout is the hang guard. */
	async function received(expected: string) {
		await (await server.client(me, context)).root(async (ctx) => {
			const ref = await ctx.get(Routes, { session: from.session });
			for (;;) {
				const event = (await ref.receipt!({ request: key }, ctx)).update;
				if (event?.delivery === "delivered") {
					assert.equal(event.text, expected);
					return;
				}
				assert.notEqual(event?.delivery, "failed");
				await new Promise<void>((resolve) => setImmediate(resolve));
			}
		}, context);
	}
	await received(question);
	await report(2, "result", result);
	server = await server.restart(context);
	await received(result);
	await report(2, "result", result);
	await assert.rejects(report(1, "question", question));
	await assert.rejects(report(3, "question", "Again?"));
	await received(result);
	await (await server.client(guest, context)).root(async (ctx) => {
		const ref = await ctx.get(Routes, { session: from.session });
		await assert.rejects(ref.receipt!({ request: key }, ctx));
	}, context);
	await (await server.client(me, context)).root(async (ctx) => {
		const other = await ctx.get(AgentConversation, { session: from.session, conversation: branch });
		const untouched = await other.entries!({ limit: 100, order: "descending" }, ctx);
		assert.ok(!untouched.items.some((x: unknown) => (x as { kind: string }).kind === Update.kind));
		for (const session of [to.session, from.session]) {
			const feed = await ctx.get(AgentConversation, { session, conversation: ROOT_CONVERSATION });
			const rows = await feed.entries!({ limit: 100, order: "descending" }, ctx);
			const notices = rows.items.filter((x: unknown) => (x as { kind: string }).kind === Update.kind);
			assert.equal(notices.length, 2);
			assert.ok(!JSON.stringify(notices).includes(result));
		}
	}, context);
	await (await thingsStore(server.host, context)).removeWorkspace({ workspace: unrecorded }, context);
	await server.host.root(async (ctx) => {
		const jobs = await ctx.get(Ledger, {});
		while (await jobs.get({ request: key }, ctx)) await new Promise<void>((resolve) => setImmediate(resolve));
		assert.equal(await jobs.latest({ request: key }, ctx), null);
	}, context);
	await (await server.client(me, context)).root(async (ctx) => {
		const ref = await ctx.get(Routes, { session: from.session });
		await assert.rejects(ref.receipt!({ request: key }, ctx));
	}, context);
});
