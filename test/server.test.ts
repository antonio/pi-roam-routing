import assert from "node:assert/strict";
import test from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	sessionOf,
	until,
	type SessionId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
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
import { Handoff, Routes } from "../contract.ts";

// Use the same workspace, worker and client APIs that the host uses, across a server restart.
test("only the sender can dispatch the exact review, once, while opted in", async (t) => {
	let server = await testServer({ plugins: [folder, TEST_MODEL_PROVIDER] }, context);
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
		return current;
	}, context);
	assert.deepEqual(server.errors, []);
	server = await server.restart(context);
	await (await server.client(me, context)).root(async (ctx) => {
		const ref = await ctx.get(Routes, { session: from.session });
		assert.equal(await ref.confirm!(decision, ctx), "delivered");
		const feed = await ctx.get(AgentConversation, { session: to.session, conversation: ROOT_CONVERSATION });
		const page = await feed.entries!({ limit: 100, order: "descending" }, ctx);
		assert.equal(page.items.filter((x: unknown) => (x as { kind: string }).kind === Handoff.kind).length, 1);
	}, context);
});
