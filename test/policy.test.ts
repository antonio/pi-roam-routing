import test from "node:test";
import assert from "node:assert/strict";
import { match, reserve } from "../policy.ts";

// A spoken project name cannot distinguish two projects with the same name.
test("no configured coordinator and two matching coordinators are distinct refusals", () => {
	assert.equal(match([], "Garden"), "missing");
	const first = { project: "A", name: "Garden" },
		second = { project: "B", name: "Garden" };
	assert.equal(match([first, second], "garden"), "ambiguous");
	assert.equal(match([first, second], "B"), second);
	assert.equal(match([first], " garden "), first);
});

// Only the reviewed destination can be retried, even after losing the acknowledgement.
test("a pending send pins the preview and cannot be cancelled or repointed", () => {
	assert.equal(reserve("draft", "", "old", "confirm"), "pending");
	assert.equal(reserve("pending", "old", "old", "confirm"), "pending");
	assert.equal(reserve("delivered", "old", "old", "confirm"), "delivered");
	assert.throws(() => reserve("pending", "old", "new", "confirm"));
	assert.throws(() => reserve("pending", "old", "old", "cancel"));
	assert.equal(reserve("draft", "", "", "cancel"), "cancelled");
	assert.throws(() => reserve("cancelled", "", "old", "confirm"));
});
