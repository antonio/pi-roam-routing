import assert from "node:assert/strict";
import test from "node:test";
import { folder } from "./plugin.ts";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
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
		const page = await openPage({ plugins: [folder, TEST_MODEL_PROVIDER], as: owner, viewport }, ctx);
		const { browser, server } = page;
		t.after(async () => {
			await page.close(ctx);
			assert.deepEqual(server.errors, []);
			assert.deepEqual(browser.errors, []);
		});
		const store = await thingsStore(server.host, ctx);
		const by = { kind: page.as.kind, person: page.as.person };
		const brief = "Check irrigation. Evidence: valve 3 stayed open.";
		const provider = await testModelProvider(
			server,
			{
				workspace: store.pi,
				by: page.as,
				script: [callAnswer("draft_route", { project: "Garden", brief }), "Review the draft in Routes."],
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
		/** A fresh project and session with the scripted model; no external account. */
		async function place(name: string) {
			const project = await store.makeWorkspace(
				{ workspace: store.pi, kind: Project.name, name, input: { folder: ids.folder(server.home) }, by },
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
		await browser.settled("[data-receipt] [data-assignment]");
		await browser.screenshot(`previews/receipt-${viewport.width}.png`);
		await browser.click("[data-receipt] [data-assignment]");
		await browser.settled("[data-opening]");
		assert.ok((await browser.text("[data-opening]")).includes(brief));
	});
