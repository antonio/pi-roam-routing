# Project routing

Review and send a brief to a project coordinator. This plugin works within one Pi Roam 1.12.0 server. Both conversations keep their existing permissions and agent inbox rules.

## Install and try

With the intended Pi running, from a fresh checkout:

```sh
npm ci --ignore-scripts
pi-roam plugin check .
pi-roam plugin install "$PWD"
```

Apply in Plugins if prompted. In Coding, open an existing session directly under the receiving project. A person with Share on both can open **Routes** below the composer and choose **Use this session as project coordinator**. To switch, stop coordinating in the old session first.

In a different session, ask “Route the stuck valve to Garden. Include the valve 3 reading.” The agent calls `draft_route`. Open **Routes → Review**. Check the destination ID and reader count, source link and exact text. Cancel discards the draft. Confirm sends one plugin input, even to a replies-only inbox. It starts a model turn, grants nobody access and gives no permission to execute the work. The link opens the original exchange only for readers who already have access. Anyone with access to the receiving transcript can read the brief, including people added later.

## Recovery and removal

- Missing or ambiguous coordinator: check project name, opt-in and your Read and Send access to both sessions. For duplicate names, ask for a new draft with the project workspace ID.
- Rejected review: access, audience or destination may have changed. Review again before sending.
- Pending: delivery may already have happened. Reopen Routes and retry the same request, not a new draft. If permissions changed, check with the coordinator before doing anything else. Delivered acknowledges the input only.
- To pause, turn Project routing off in Plugins. Turn it back on to resume. To remove, run `pi-roam plugin remove` and select the folder. Disabling is not erasure. The plugin keeps the brief while unresolved, clears it on cancellation or delivery, and drops routing rows when their sessions are permanently removed while it is enabled. Transcript entries remain subject to Pi Roam's retention.

## Verification

With Node 26 and Chrome or Chromium (`CHROMIUM_BIN` if not on PATH), run `npm test` and `npm run browser`. The tests use temporary servers and scripted models. Phone-sized screenshots are not evidence of physical device behavior.
