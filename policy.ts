/** Only an exact project id or a unique visible name is routable. */
export function match<T extends { project: string; name: string }>(visible: readonly T[], hint: string) {
	const wanted = hint.trim();
	const exact = visible.find((x) => x.project === wanted);
	if (exact) return exact;
	const found = visible.filter((x) => x.name.toLowerCase() === wanted.toLowerCase());
	return found.length === 0 ? "missing" : found.length === 1 ? found[0]! : "ambiguous";
}

/** A committed reservation survives a lost reply. Neither retry nor cancellation may redirect it. */
export function reserve(status: string, previous: string, version: string, action: "confirm" | "cancel") {
	if (action === "cancel" && (status === "draft" || status === "cancelled")) return "cancelled";
	if (action === "confirm" && version && (status === "draft" || previous === version)) {
		if (status === "delivered") return "delivered";
		if (status === "pending" || status === "draft") return "pending";
	}
	throw new Error("Request changed");
}
