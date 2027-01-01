import { defineFacet, type SessionId, type Static } from "@earendil-works/pi-roam/v1";
import { type EntryRecord, useAction, useHeld, useLinks, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import {
	composerPart,
	entryRenderer,
	TranscriptEntryLink,
	type ComposerButtonProps,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type ComponentProps, useState, useRef } from "react";
import { Handoff, Routes, type Review, Opening, Receipt, Update, type Outcome } from "./contract.ts";

/** The composer and the dialog both need a touch-sized target. */
function Action({ style, ...props }: ComponentProps<"button">) {
	const primary = "data-confirm" in props;
	return (
		<button
			{...props}
			style={{
				background: primary ? "#185647" : "transparent",
				color: primary ? "white" : "inherit",
				border: "1px solid GrayText",
				borderRadius: 10,
				padding: "8px 12px",
				minHeight: 44,
				cursor: "pointer",
				margin: 2,
				...style,
			}}
		/>
	);
}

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

/** Stop showing a previously fetched result as soon as the assignment becomes unavailable. */
function AssignmentDetails({ session, children }: { session: SessionId; children: React.ReactNode }) {
	const place = useWorkspace(session, ["info"] as const);
	if (place.kind !== "ready" || !place.held.data.info.present) return null;
	return children;
}

/** A link is only returned to the original sender after checking current access. */
function Result({ request, session }: { request: string; session: SessionId }) {
	const links = useLinks();
	const hold = useHeld(Routes, { session }, ["requests"] as const);
	const api = hold.kind === "ready" ? hold.held.can.person : undefined;
	const action = useAction(api);
	const [result, setResult] = useState<Static<typeof Outcome>>();
	const [chosen, setChosen] = useState("");
	if (!api || hold.kind !== "ready" || !hold.held.data.requests.some((x) => x.request === request)) return null;
	return (
		<>
			<Action
				data-placement=""
				type="button"
				disabled={action.pending}
				onClick={() =>
					void action.run(async (ctx) => {
						setResult(undefined);
						const answer = await api.receipt({ request }, ctx);
						setResult(answer);
						setChosen(answer.suggestion ?? "");
					})
				}
			>
				Check placement and updates
			</Action>
			{result && (
				<div data-placement-state={result.status}>
					{result.status === "creating" ? (
						<>
							<p>Creation uncertain. Verify the existing session before sending. A suggestion is not proof.</p>
							<label>
								Verified session ID
								<input value={chosen} onChange={(e) => setChosen(e.target.value)} />
							</label>
							{chosen && (
								<>
									<a href={links.href({ kind: "workspace", workspace: chosen as SessionId })}>
										Inspect session
									</a>
									<Action
										type="button"
										disabled={action.pending}
										onClick={() =>
											void action.run(async (ctx) => {
												await api.recover({ request, assignment: chosen as SessionId }, ctx);
												setResult(await api.receipt({ request }, ctx));
											})
										}
									>
										Confirm existing session and send
									</Action>
								</>
							)}
						</>
					) : (
						result.status
					)}
					{result.assignment && (
						<AssignmentDetails session={result.assignment}>
							{result.update && (
								<section data-latest={result.update.kind}>
									<strong>
										{result.update.kind === "question" ? "Input requested · no approval granted" : "Result"}
									</strong>
									<p style={{ whiteSpace: "pre-wrap" }}>{result.update.text}</p>
									<small>Notice: {result.update.delivery}</small>
								</section>
							)}
							{result.assignment && (
								<p>
									<a data-assignment="" href={links.href({ kind: "workspace", workspace: result.assignment })}>
										Open assignment
									</a>
								</p>
							)}
						</AssignmentDetails>
					)}
				</div>
			)}
			{action.error && <p>Placement unavailable. Verify access and try again.</p>}
		</>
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
			<Action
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
			</Action>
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
				<header>
					<Action type="button" style={{ float: "right" }} onClick={() => dialog.current?.close()}>
						Close
					</Action>
					<strong>Project routing</strong>
				</header>
				{requests.length === 0 && <p>Ask the agent to route a brief to a project.</p>}
				{requests.map((row) => (
					<section key={row.request} style={{ paddingBlock: 12 }}>
						<strong data-status={row.status}>{row.status === "delivered" ? "Delivered" : row.status}</strong>
						<p>
							<Source {...row} session={session} />
						</p>
						{row.status === "delivered" && <Result request={row.request} session={session} />}
						{row.status !== "delivered" &&
							(review?.request === row.request ? (
								<div data-preview="">
									<p>
										Allow this coordinator to see eligible session names, defer, reuse a session, or create a
										private one as you in this project or an accessible non-private subproject. Only this
										brief can be forwarded. No execution approval.
									</p>
									<strong>
										{review.project} → {review.recipient}
									</strong>
									<p>
										{review.destination} · {review.readers} {review.readers === 1 ? "person" : "people"} with
										read access
									</p>
									<p style={{ whiteSpace: "pre-wrap" }}>{review.text}</p>
									<Action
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
									</Action>
								</div>
							) : (
								<Action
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
								</Action>
							))}
						{row.status === "draft" && (
							<Action
								type="button"
								disabled={action.pending}
								data-cancel=""
								onClick={() => void action.run((ctx) => api.cancel({ request: row.request }, ctx))}
							>
								Cancel draft
							</Action>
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
						<Action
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
						</Action>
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
	entryRenderer(self, Update, ({ entry, session }) => (
		<section data-update={entry.data.kind}>
			<strong>Assignment {entry.data.kind} · no approval granted</strong>{" "}
			<Result session={session} request={entry.data.request} />
		</section>
	));
	entryRenderer(self, Opening, ({ entry }) => <section data-opening="">{entry.data.text}</section>);
	entryRenderer(self, Receipt, ({ entry, session }) => (
		<section data-receipt="">
			<strong>Routing: {entry.data.status}</strong> <Result session={session} request={entry.data.request} />
		</section>
	));
	entryRenderer(self, Handoff, ({ entry }) => (
		<section data-handoff="">
			<p style={{ whiteSpace: "pre-wrap" }}>{entry.data.text}</p>
			<Source {...entry.data} />
		</section>
	));
});
