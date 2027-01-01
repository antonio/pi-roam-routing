import { defineFacet, type SessionId } from "@earendil-works/pi-roam/v1";
import { type EntryRecord, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import {
	composerPart,
	entryRenderer,
	TranscriptEntryLink,
	type ComposerButtonProps,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useState, useRef } from "react";
import { Handoff, Routes, type Review } from "./contract.ts";

/** Keep navigation on Roam's own entry-link provider. */
function Source({
	session,
	conversation,
	entry,
}: {
	session: SessionId;
	conversation: NonNullable<ComposerButtonProps["where"]["conversation"]>;
	entry: number;
}) {
	return (
		<TranscriptEntryLink session={session} conversation={conversation} entry={entry as EntryRecord["id"]}>
			{(href) => (
				<a href={href}>
					Original exchange · {conversation}/{entry}
				</a>
			)}
		</TranscriptEntryLink>
	);
}

/** One composer's private list, destroyed on session change or loss of access. */
function Panel({ session, conversation }: Required<Pick<ComposerButtonProps["where"], "session" | "conversation">>) {
	const hold = useHeld(Routes, { session }, ["requests"] as const);
	const api = hold.kind === "ready" ? hold.held.can.person : undefined;
	const action = useAction(api);
	const dialog = useRef<HTMLDialogElement>(null);
	const [setting, setSetting] = useState<string>();
	const [review, setReview] = useState<Review & { request: string }>();
	if (hold.kind !== "ready" || !api) return null;
	const requests = hold.held.data.requests.filter(
		(row) => row.conversation === conversation && row.status !== "cancelled",
	);
	const count = requests.filter((x) => x.status !== "delivered").length;
	return (
		<>
			<button
				type="button"
				data-routes=""
				data-drafts={count || undefined}
				onClick={() => {
					setReview(undefined);
					dialog.current?.showModal();
					void action.overlap(async (ctx) => setSetting(await api.setting({}, ctx)));
				}}
			>
				Routes {count || ""}
			</button>
			<dialog
				data-routing=""
				ref={dialog}
				style={{
					margin: "auto",
					width: "min(92vw,32rem)",
					maxHeight: "85dvh",
					overflow: "auto",
					borderRadius: 12,
					border: "1px solid GrayText",
					padding: 20,
					overflowWrap: "anywhere",
				}}
			>
				<style>
					{
						"dialog[data-routing] button,[data-routes]{border:1px solid color-mix(in srgb,currentColor 30%,transparent);border-radius:12px;background:transparent;color:inherit;font:inherit;padding:8px 14px;min-height:42px;cursor:pointer}dialog[data-routing] [data-confirm]{color:white;background:#185647}dialog[data-routing] button:disabled{opacity:.55}dialog[data-routing]::backdrop{background:#15241e66}dialog[data-routing] hr{opacity:.25;margin-block:18px}dialog[data-routing] a,[data-handoff] a{color:inherit;text-decoration:underline}dialog[data-routing] p{margin:12px 0}dialog[data-routing] header{line-height:42px}dialog[data-routing] button{margin:2px}"
					}
				</style>
				<header>
					<button type="button" style={{ float: "right" }} onClick={() => dialog.current?.close()}>
						Close
					</button>
					<strong>Project routing</strong>
				</header>
				{requests.length === 0 && <p>Ask the agent to route a brief to a project.</p>}
				{requests.map((row) => (
					<section key={row.request} style={{ paddingBlock: 12 }}>
						<strong data-status={row.status}>
							{row.status === "delivered" ? "Delivered · awaiting placement" : row.status}
						</strong>
						<p>
							<Source {...row} session={session} />
						</p>
						{row.status !== "delivered" &&
							(review?.request === row.request ? (
								<div data-preview="">
									<strong>
										{review.project} → {review.recipient}
									</strong>
									<p>
										{review.destination} · {review.readers} {review.readers === 1 ? "person" : "people"} with
										read access
									</p>
									<p style={{ whiteSpace: "pre-wrap" }}>{review.text}</p>
									<button
										type="button"
										disabled={action.pending}
										data-confirm=""
										onClick={() =>
											void action.run((ctx) =>
												api.confirm({ request: row.request, version: review.version }, ctx),
											)
										}
									>
										{row.status === "pending" ? "Retry delivery" : "Confirm and send"}
									</button>
								</div>
							) : (
								<button
									type="button"
									data-review=""
									disabled={action.pending}
									onClick={() =>
										void action.run(async (ctx) =>
											setReview({
												...(await api.review({ request: row.request }, ctx)),
												request: row.request,
											}),
										)
									}
								>
									Review
								</button>
							))}
						{row.status === "draft" && (
							<button
								type="button"
								disabled={action.pending}
								data-cancel=""
								onClick={() => void action.run((ctx) => api.cancel({ request: row.request }, ctx))}
							>
								Cancel draft
							</button>
						)}
					</section>
				))}
				{action.error && (
					<p role="alert">Failed or rejected. Check access and project name, then review again. {action.error}</p>
				)}
				<hr />
				{setting === "other" ? (
					<p>Another session coordinates this project.</p>
				) : (
					setting && (
						<button
							type="button"
							disabled={action.pending}
							data-designate={setting === "none" ? "" : undefined}
							data-revoke={setting === "here" ? "" : undefined}
							onClick={() =>
								void action.run(async (ctx) => {
									await api.configure({ action: setting === "here" ? "revoke" : "designate" }, ctx);
									setSetting(await api.setting({}, ctx));
								})
							}
						>
							{setting === "here" ? "Stop coordinating" : "Use this session as project coordinator"}
						</button>
					)
				)}
			</dialog>
		</>
	);
}

export default defineFacet((_host, self) => {
	composerPart(self, {
		slot: "below",
		part: "antonio.routing.routes",
		component: ({ where }) =>
			where.session && where.conversation ? (
				<Panel key={where.session + where.conversation} session={where.session} conversation={where.conversation} />
			) : null,
	});
	entryRenderer(self, Handoff, ({ entry }) => (
		<section data-handoff="">
			<p style={{ whiteSpace: "pre-wrap" }}>{entry.data.text}</p>
			<Source {...entry.data} />
		</section>
	));
});
