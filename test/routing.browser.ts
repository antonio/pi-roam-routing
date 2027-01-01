import assert from "node:assert/strict";
import { cp, symlink, rm } from "node:fs/promises";
import { join } from "node:path";
import { ServerRuntime, SessionAccess, callerKey } from "@earendil-works/pi-roam/v1/server";
import test from "node:test";
import { folder } from "./plugin.ts";
import { BACKGROUND_CONTEXT as ctx, until, type SessionId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { AgentKind, type AgentThingId, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	DESKTOP,
	ids,
	openPage,
	owner,
	PHONE,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";

// The real server, worker and page must agree on the brief and who sent it.
for (const viewport of [PHONE, DESKTOP])
	test(`Review and deliver on a ${viewport.width}px screen`, async (t) => {
		const page = await openPage({ plugins: [TEST_MODEL_PROVIDER], as: owner, viewport }, ctx);
		const { browser, server } = page;
		t.after(async () => {
			await page.close(ctx);
			assert.deepEqual(server.errors, []);
			assert.deepEqual(browser.errors, []);
		});
		const plugin = join(server.userRoot, "routing");
		await cp(folder, plugin, { recursive: true });
		if (process.env.COMPANION_PLUGIN) {
			const companion = join(server.userRoot, "companion");
			for (const name of ["plugin.json", "plugin.ts", "web.tsx", "server.ts", "src"]) {
				await cp(join(process.env.COMPANION_PLUGIN, name), join(companion, name), { recursive: true });
			}
			await symlink(join(process.env.COMPANION_PLUGIN, "node_modules"), join(companion, "node_modules"), "junction");
		}
		assert.equal((await server.apply(ctx)).stopped, undefined);
		const store = await thingsStore(server.host, ctx);
		const by = { kind: page.as.kind, person: page.as.person };
		const brief = "Check irrigation. Evidence: valve 3 stayed open.";
		const provider = await testModelProvider(
			server,
			{
				workspace: store.pi,
				by: page.as,
				script: [
					callAnswer("draft_route", { project: "Garden", brief }),
					"Review the draft in Routes.",
					"Receipt received.",
					"The update is available in Routes.",
				],
			},
			ctx,
		);
		const coordinator = await testModelProvider(
			server,
			{
				workspace: store.pi,
				by: page.as,
				name: "Planner",
				script: [
					callAnswer("place_route", {
						request: "latest",
						action: "create",
						target: "here",
						name: "Check the valve",
					}),
					"Placed.",
				],
			},
			ctx,
		);
		const answer = "Valve closed at sunrise. No change required.";
		const helper = await testModelProvider(
			server,
			{ workspace: store.pi, by: page.as, name: "Helper", script: ["Gauge checked."] },
			ctx,
		);
		const assignment = await testModelProvider(
			server,
			{
				workspace: store.pi,
				by: page.as,
				name: "Inspector",
				script: [
					callAnswer("codemode", {
						code: `return await tools.pi__subagents__tools__spawn({name:"gauge",task:"Read the gauge.",wait:true,tools:[],model:{provider:"${helper}",model:"faux-1",thinking:"off"}})`,
					}),
					callAnswer("report_route", { request: "latest", sequence: 1, kind: "result", text: answer }),
					"Reported.",
				],
			},
			ctx,
		);
		/** A fresh project and session with the scripted model; no external account. */
		async function place(name: string) {
			const project = await store.makeWorkspace(
				{
					workspace: store.pi,
					kind: Project.name,
					name,
					input: {
						folder: ids.folder(server.home),
						model: { provider: assignment, model: "faux-1", thinking: "off" },
					},
					by,
				},
				ctx,
			);
			const session = await store.makeWorkspace(
				{
					workspace: project,
					kind: SessionWorkspace.name,
					name: name + " desk",
					input: {
						shared: false,
						model: { provider: name === "Garden" ? coordinator : provider, model: "faux-1", thinking: "off" },
					},
					by,
				},
				ctx,
			);
			return `/w/${store.pi}/${project}/${session}?app=pi.coding.app`;
		}
		const to = await place("Garden"),
			from = await place("Kitchen");
		await page.open(to);
		await browser.settled("[data-routes]");
		await browser.click("[data-routes]");
		await browser.click("[data-designate]");
		await browser.settled("[data-revoke]");
		const runtime = (await server.host.registry(ServerRuntime, ctx)).value;
		for (const on of [false, true]) {
			const changed = await runtime.plugins.change(
				{ kind: "switch", request: { plugins: [ids.plugin("antonio.routing")], on } },
				ctx,
			);
			assert.equal(changed.kind, "delivered");
			await browser.wait("!!document.querySelector('[data-routes]')===" + on);
		}
		await browser.click("[data-routes]");
		await browser.settled("[data-revoke]");
		await page.open(from);
		const editor = '[data-coding-session] [data-message][contenteditable="true"]';
		await browser.settled(editor);
		await browser.type(editor, "Send that valve 3 stayed open to Garden please. Private: apricots.");
		await browser.click("[data-composer-send]");
		await browser.settled("[data-drafts]");
		await browser.click("[data-routes]");
		await browser.click("[data-review]");
		await browser.settled("[data-confirm]");
		const preview = await browser.text("[data-preview]");
		assert.ok(preview.includes(brief));
		assert.ok(preview.includes("Garden desk"));
		assert.ok(!preview.includes("apricots"));
		await browser.screenshot(`previews/route-${viewport.width}.png`);
		await browser.click("[data-confirm]");
		await browser.settled("[data-status=delivered]");
		await page.open(to);
		await browser.settled("[data-handoff]");
		assert.ok((await browser.text("[data-handoff]")).includes(brief));
		assert.ok(!(await browser.text("[data-transcript]")).includes("apricots"));
		assert.equal(await browser.evaluate("document.querySelectorAll('[data-handoff]').length"), 1);
		await browser.wait(
			"document.querySelector('[data-transcript-answer=final]') && !document.querySelector('[data-composer-stop]')",
		);
		await browser.click("[data-handoff] a");
		await browser.wait("document.querySelector('[data-transcript]')?.textContent.includes('apricots')");
		await browser.settled("[data-receipt] [data-placement]");
		await browser.click("[data-receipt] [data-placement]");
		await browser.wait("!!document.querySelector('[data-receipt] [data-assignment]')");
		await browser.evaluate(
			"document.querySelector('[data-receipt] [data-assignment]').scrollIntoView({block:'center'})",
		);
		await browser.settled("[data-receipt] [data-assignment]");
		await browser.screenshot(`previews/receipt-${viewport.width}.png`);
		const destination = await browser.evaluate<string>(
			"document.querySelector('[data-receipt] [data-assignment]').href",
		);
		await browser.click("[data-receipt] [data-assignment]");
		await browser.settled("[data-opening]");
		assert.ok((await browser.text("[data-opening]")).includes(brief));
		await page.open(from);
		await browser.wait("!!document.querySelector('[data-update=result] [data-placement]')");
		await browser.evaluate(
			"document.querySelector('[data-update=result] [data-placement]').scrollIntoView({block:'center'})",
		);
		await browser.settled("[data-update=result] [data-placement]");
		await browser.click("[data-update=result] [data-placement]");
		await browser.wait("!!document.querySelector('[data-update=result] [data-latest=result]')");
		await browser.evaluate(
			"document.querySelector('[data-update=result] [data-latest=result]').scrollIntoView({block:'center'})",
		);
		await browser.settled("[data-update=result] [data-latest=result]");
		assert.ok((await browser.text("[data-update=result] [data-latest=result]")).includes(answer));
		await browser.screenshot(`previews/result-${viewport.width}.png`);
		await server.host.root(
			async (root) => {
				const session = new URL(destination).pathname.split("/").at(-1) as SessionId;
				const access = await root.get(SessionAccess, { session, callerKey: callerKey(page.as) });
				const answer = await until(access.answer, (x) => x !== null, root);
				const agent = await root.get(AgentKind.contract, {
					workspace: session,
					thing: answer!.agentThing as AgentThingId,
				});
				assert.equal((await until(agent.model!, (x) => x !== null, root))?.provider, assignment);
				assert.equal((await until(agent.location!, (x) => x !== null, root))?.folder, server.home);
				const children = await until(agent.subagents!, () => true, root);
				assert.equal(children.rows[0]?.name, "gauge");
			},
			ctx,
			{ principal: page.as },
		);
		await rm(plugin, { recursive: true });
		assert.equal((await server.apply(ctx)).stopped, undefined);
		await browser.wait("!document.querySelector('[data-routes]')");
	});
