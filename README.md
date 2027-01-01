# Project routing

Review and send a brief to a project coordinator. This plugin works within one Pi Roam 1.12.0 server. Both conversations keep their existing permissions and agent inbox rules.

## Install and try

Use an installed Pi Roam CLI outside the plugin checkout. A server started from the checkout's own dependency refuses to install a folder containing its built-in plugins. With the intended Pi running, from a fresh checkout:

```sh
npm ci --ignore-scripts
pi-roam plugin check .
pi-roam plugin install "$PWD"
```

Apply in Plugins if prompted. In Coding, open an existing session directly under the receiving project. A person with Share on both can open **Routes** below the composer and choose **Use this session as project coordinator**. To switch, stop coordinating in the old session first.

In a different session, ask “Route the stuck valve to Garden. Include the valve 3 reading.” The agent calls `draft_route`. Open **Routes → Review**. Check the destination ID, number of people and any other sessions whose agents have transcript access, source link and exact text. A change of readers before delivery invalidates the review. Cancel discards the draft. Confirm sends one plugin input, even to a replies-only inbox. It starts a model turn, grants nobody access and gives no permission to execute the work. The link opens the original exchange only for readers who already have access. Anyone with access to the receiving transcript can read the brief, including people added later.

## Placement

Confirming also lets the coordinator see eligible names and choose to defer, reuse a session or create a private session on your behalf. The agent calls `place_route` with `options` before deciding. Placement stays in the opted-in project and its accessible non-private subprojects. A new session uses the project's folder and model defaults. A reused session must not add readers to the brief. The opening input is for triage only. A coordinator or assignment can use native subagents under its usual permissions.

The receipt returns to the conversation you routed from. Choose **Check placement and updates → Open assignment**. Closing your browser does not stop the coordinator. Lost a response? Check the same request in Routes. Retrying placement on the same handoff uses its recorded ID.

A server interruption during creation can leave a reservation without a session ID. Pi Roam 1.12.0 cannot repeat session creation by key. Routing leaves it pending rather than creating another. The coordinator can suggest an existing session. Verify the project, session and ID yourself, then confirm that existing session in Routes. A matching name is not proof. If you cannot verify it, leave it pending.

## Updates

The assignment agent uses `report_route` with the request ID from its opening, a sequence starting at 1, the kind (`question` or terminal `result`) and a short message. A question might be “May I change the valve setting?” Forwarding it never grants permission.

The coordinator and the original conversation receive a notification. Shared transcripts contain the notification, not the private answer. As the original sender, click **Check placement and updates** to read the latest message. The server checks your access to the source and assignment again. The route stores only the latest update. Once the server accepts one, a persistent delivery job can resume after restart; no browser needs to stay open. If a notification fails, restore access and ask the assignment to retry the same sequence and text before reporting anything newer.

## Recovery and removal

- Missing or ambiguous coordinator: check project name, opt-in and your Read and Send access to both sessions. For duplicate names, ask for a new draft with the project workspace ID.
- Rejected review: access, audience or destination may have changed. Review again before sending.
- Pending: delivery may already have happened. Reopen Routes and retry the same request, not a new draft. If permissions changed, check with the coordinator before doing anything else. Delivered acknowledges the input only.
- To pause, turn Project routing off in Plugins. Turn it back on to resume. To remove, run `pi-roam plugin remove "$PWD"` from the checkout. Disabling is not erasure. The plugin keeps the brief while unresolved, clears it on cancellation, deferral or placement, and drops routing rows when their sessions are permanently removed while it is enabled. Transcript entries remain subject to Pi Roam's retention.

## Verification

With Node 26 and Chrome or Chromium (`CHROMIUM_BIN` if not on PATH), run `npm test` and `npm run browser`. The tests use temporary servers and scripted models. Phone-sized screenshots are not evidence of physical device behavior.
