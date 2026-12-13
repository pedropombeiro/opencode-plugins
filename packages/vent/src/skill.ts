import type { Skill } from '@opencode/plugin';
import type { ChangeRequestApproval, DestinationConfig, ResolvedVentOptions } from './options.ts';

export const RESOLVE_VENT_SKILL_ID = 'resolve-vent';

function formatInlineCodes(items: readonly string[]): string {
  return items.map((item) => `\`${item}\``).join(', ');
}

function describeChangeRequestPolicy(config: DestinationConfig): string {
  if (!config.changeRequest) return '';

  return config.changeRequest.approval === 'auto'
    ? ' Fixes must land through a PR/MR, opened without asking.'
    : ' Fixes must land through a PR/MR, opened after the user approves.';
}

function describeDestinationTarget(name: string, config: DestinationConfig): string {
  return `${describeDestinationLocation(name, config)}${describeChangeRequestPolicy(config)}`;
}

function describeLabelScheme(config: IssueDestinationConfig): string {
  const category = config.categoryLabelPrefix
    ? `, category labels \`${config.categoryLabelPrefix}*\``
    : '';
  const allowed = config.allowedLabelPrefixes
    ? `, allowed label prefixes ${formatInlineCodes(Object.keys(config.allowedLabelPrefixes))}`
    : '';

  return `${category}${allowed}`;
}

function describeDestinationLocation(name: string, config: DestinationConfig): string {
  if (config.type === 'gitlab') {
    const confidentiality = config.confidential ? 'confidential ' : '';
    const epic = config.epic ? `, under epic \`${config.epic}\`` : '';
    const labels = config.labels.length > 0 ? `, labeled ${formatInlineCodes(config.labels)}` : '';
    const scheme = describeLabelScheme(config);
    const resolutionPrefix = config.resolutionLabelPrefix
      ? `, resolution prefix \`${config.resolutionLabelPrefix}\``
      : '';
    const reopen =
      config.reopenLabels && config.reopenLabels.length > 0
        ? `, reopen labels ${formatInlineCodes(config.reopenLabels)}`
        : '';

    return `- **${name}** (GitLab \`${config.host}\`): ${confidentiality}issues/work items in \`${config.project}\`${epic}${labels}${scheme}${resolutionPrefix}${reopen}.`;
  }

  if (config.type === 'github') {
    const labels = config.labels.length > 0 ? `, labeled ${formatInlineCodes(config.labels)}` : '';
    const scheme = describeLabelScheme(config);
    const resolutionPrefix = config.resolutionLabelPrefix
      ? `, resolution prefix \`${config.resolutionLabelPrefix}\``
      : '';
    const reopen =
      config.reopenLabels && config.reopenLabels.length > 0
        ? `, reopen labels ${formatInlineCodes(config.reopenLabels)}`
        : '';

    return `- **${name}** (GitHub \`${config.host}\`): issues in \`${config.repo}\`${labels}${scheme}${resolutionPrefix}${reopen}.`;
  }

  return `- **${name}** (Markdown file): sections in \`${config.path}\`.`;
}

function summarizeDestinationExamples(destinations: Record<string, DestinationConfig>): string {
  const examples: string[] = [];

  for (const config of Object.values(destinations)) {
    if (config.type === 'gitlab') {
      examples.push(`\`${config.project}\` GitLab issues/work items`);
    } else if (config.type === 'github') {
      examples.push(`\`${config.repo}\` GitHub issues`);
    } else {
      examples.push(`\`${config.path}\` entries`);
    }
  }

  if (examples.length === 0) return '';

  return `, such as ${examples.join(' or ')}`;
}

type IssueDestinationConfig = Exclude<DestinationConfig, { type: 'file' }>;

function describeClosedDuplicateGuidance(
  destinations: Record<string, DestinationConfig>,
): string[] {
  const issueDestinations = Object.entries(destinations).filter(
    (entry): entry is [string, IssueDestinationConfig] => entry[1].type !== 'file',
  );

  if (issueDestinations.length === 0) {
    return [];
  }

  const lines: string[] = [
    '',
    '   If a matching item is closed, follow that destination’s closed-match rules:',
  ];

  for (const [name, config] of issueDestinations) {
    const prefixNote = config.resolutionLabelPrefix
      ? `removing its \`${config.resolutionLabelPrefix}*\` labels`
      : 'keeping its existing labels';

    if (config.reopenLabels && config.reopenLabels.length > 0) {
      const reopen = config.reopenLabels.map((label) => `\`${label}\``).join(' or ');
      const otherExamples = config.resolutionLabelPrefix
        ? ` (such as \`${config.resolutionLabelPrefix}fixed\` or \`${config.resolutionLabelPrefix}intended\`)`
        : '';

      lines.push(
        `   - **${name}**: ${reopen} marks an item closed without a confirmed fix, so the new report is additional evidence. Ask the user, then reopen it (\`vent\` with \`onClosedMatch: "reopen"\` and \`closedMatchUrl\`, or manually reopen, ${prefixNote}, and comment with the new evidence). Other closed items${otherExamples} indicate a likely regression: file a new item that links the closed one (\`onClosedMatch: "create"\` and \`closedMatchUrl\`) and check why the earlier fix or documentation did not hold.`,
      );
    } else {
      lines.push(
        `   - **${name}**: no \`reopenLabels\` are configured. Ask the user whether to reopen the closed item and add the new evidence (\`vent\` with \`onClosedMatch: "reopen"\` and \`closedMatchUrl\`, ${prefixNote}) or to file a new item that links the closed one (\`onClosedMatch: "create"\` and \`closedMatchUrl\`).`,
      );
    }
  }

  return lines;
}

function changeRequestDestinationNames(
  destinations: Record<string, DestinationConfig>,
  approval?: ChangeRequestApproval,
): string[] {
  return Object.entries(destinations)
    .filter(
      ([, config]) =>
        config.changeRequest && (!approval || config.changeRequest.approval === approval),
    )
    .map(([name]) => name);
}

function formatNames(names: readonly string[]): string {
  return names.map((name) => `**${name}**`).join(', ');
}

function describeChangeRequestApproval(destinations: Record<string, DestinationConfig>): string[] {
  const ask = changeRequestDestinationNames(destinations, 'ask');
  const auto = changeRequestDestinationNames(destinations, 'auto');
  const askLine = [
    '   - Draft the branch name, commit message, PR/MR title and description, and',
    '     the vent item comment, then ask once with the `question` tool before',
    '     pushing the branch, opening the PR/MR, and posting the comment.',
  ];
  const autoLine = [
    '   - Push the branch, open the PR/MR, and post the vent item comment without',
    '     asking. The destination configuration (`changeRequest.approval: "auto"`)',
    '     authorizes these steps only: still ask before merging, or before posting',
    '     anywhere else.',
  ];

  if (auto.length === 0) return askLine;
  if (ask.length === 0) return autoLine;

  return [
    `   - For ${formatNames(ask)}: draft the branch name, commit message, PR/MR title`,
    '     and description, and the vent item comment, then ask once with the',
    '     `question` tool before pushing the branch, opening the PR/MR, and posting',
    '     the comment.',
    `   - For ${formatNames(auto)}: push the branch, open the PR/MR, and post the`,
    '     vent item comment without asking. The destination configuration',
    '     (`changeRequest.approval: "auto"`) authorizes these steps only: still ask',
    '     before merging, or before posting anywhere else.',
  ];
}

function describeChangeRequestStep(destinations: Record<string, DestinationConfig>): string[] {
  const names = changeRequestDestinationNames(destinations);

  if (names.length === 0) return [];

  const scope =
    names.length === Object.keys(destinations).length
      ? 'For every vent item'
      : `For vent items in ${formatNames(names)}`;

  return [
    `1. **Open a PR or MR.** ${scope}, a resolution that changes files must land`,
    '   through a GitHub pull request or GitLab merge request, so the fix is',
    '   traceable from the item. Open it in the repository that owns the changed',
    '   files, which is not necessarily the repository that holds the vent.',
    '   Resolutions that change no files (cannot reproduce, duplicates, or intended',
    '   behavior that needs no documentation change) need no PR/MR.',
    '   - Create a branch from the default branch, then commit the fix following',
    '     the repository’s commit conventions. If `git worktree list` shows linked',
    '     worktrees, create the branch in a dedicated worktree (use',
    '     `worktree_create` and `session.move`, or `git worktree add`). If not, ask',
    '     with the `question` tool whether to create a worktree or create the',
    '     branch in the current checkout. In both cases, do not run `git stash` or',
    '     `git reset` in a checkout where another session may be active.',
    '   - In the PR/MR description, summarize the root cause and the fix, and link',
    '     the full vent item URL. Do not use a closing keyword such as `Closes`:',
    '     the close-out step closes the item with a resolution label and comment.',
    '   - Once the PR/MR is open, link it from the vent item, because a mention in',
    '     the description does not create a cross-reference when the item is on',
    '     another forge or host. Comment on a GitLab or GitHub item with',
    '     `Fix proposed in <PR/MR URL>` and a one-line summary. For a Markdown file',
    '     entry, append a `### Change request` subsection with the URL to the',
    '     matching `## <title>` section.',
    ...describeChangeRequestApproval(destinations),
    '   - When `set_session_target` is available, add the PR/MR URL with',
    '     `operation: "add"` and `issue_url` set to the vent item URL, so the',
    '     session can resume when it merges.',
    '   - If the changed files cannot land through a PR/MR (for example, the',
    '     repository has no forge remote, or the user applies the change by hand),',
    '     ask the user how to proceed with the `question` tool, and state the reason',
    '     in the closing comment.',
  ];
}

function describeCloseOutSteps(destinations: Record<string, DestinationConfig>): string[] {
  const entries = Object.entries(destinations);
  const issueDestinations = entries.filter(
    (entry): entry is [string, IssueDestinationConfig] => entry[1].type !== 'file',
  );
  const fileDestinations = entries.filter(
    (entry): entry is [string, Extract<DestinationConfig, { type: 'file' }>] =>
      entry[1].type === 'file',
  );

  const changeRequestNames = changeRequestDestinationNames(destinations);
  const everyDestinationRequiresChangeRequest = changeRequestNames.length === entries.length;
  const changeRequestScope = everyDestinationRequiresChangeRequest
    ? 'When'
    : `For ${formatNames(changeRequestNames)}, when`;
  const waitForMerge =
    changeRequestNames.length > 0
      ? [
          `   1. ${changeRequestScope} the resolution opened a PR/MR, wait until it merges`,
          '      before closing, and keep the item **In review** until then. Link the',
          '      merged PR/MR URL in the resolution.',
        ]
      : [];
  const reportUncommitted = everyDestinationRequiresChangeRequest
    ? '   1. Report the merged PR/MR URL, or why the resolution needed none.'
    : `   1. Report which files are uncommitted${changeRequestNames.length > 0 ? ' outside a PR/MR' : ''}. Do not commit unless the user asks.`;

  if (issueDestinations.length === 0 && fileDestinations.length > 0) {
    const paths = fileDestinations.map(([, config]) => `\`${config.path}\``).join(' or ');

    return [
      '1. **Close out after approval.** Once the fix is in place:',
      ...waitForMerge,
      '   1. Draft a resolution summary stating the root cause, what changed, and the',
      '      changed file paths. If the failure could not be reproduced, state instead',
      '      what you tried, the OpenCode version and date, and what evidence would let',
      '      someone reproduce it next time.',
      '   1. Ask with the `question` tool whether to append a `### Resolution`',
      `      subsection to the matching \`## <title>\` section in ${paths} or remove the`,
      '      resolved section from the log.',
      '   1. Apply the approved update to the Markdown log.',
      reportUncommitted,
    ];
  }

  const configuredPrefixes = [
    ...new Set(
      issueDestinations
        .map(([, config]) => config.resolutionLabelPrefix)
        .filter((prefix): prefix is string => Boolean(prefix)),
    ),
  ];
  const primaryPrefix = configuredPrefixes[0] ?? 'resolution::';
  const formatOutcome = (suffix: string) =>
    configuredPrefixes.length <= 1
      ? `\`${primaryPrefix}${suffix}\``
      : configuredPrefixes.map((prefix) => `\`${prefix}${suffix}\``).join(' / ');
  const formatPrefixHeading = (): string => {
    switch (configuredPrefixes.length) {
      case 0:
        return 'Pick the native close reason (and a resolution label such as `resolution::<name>` if the destination uses resolution labels):';
      case 1:
        return `Pick the resolution label (\`${primaryPrefix}<name>\`, when configured on the destination) and native close reason:`;
      default:
        return `Pick the resolution label (${configuredPrefixes.map((prefix) => `\`${prefix}<name>\``).join(' or ')}, matching the destination's configured prefix) and native close reason:`;
    }
  };

  const prefixHeading = formatPrefixHeading();

  return [
    '1. **Close out after approval.** Once the fix is in place:',
    ...waitForMerge,
    '   1. Draft a closing comment stating the root cause, what changed, and the',
    `      changed file paths. For ${formatOutcome('cannot-reproduce')}, state instead what you`,
    '      tried, the OpenCode version and date, and what evidence would let someone',
    '      reproduce it next time.',
    `   1. ${prefixHeading}`,
    `      - ${formatOutcome('fixed')}: the root cause is fixed. Reason: completed (Done).`,
    `      - ${formatOutcome('mitigated')}: a workaround or agent rule is in place while the`,
    '        root cause is external or unknown. Reason: completed (Done).',
    `      - ${formatOutcome('intended')}: the behavior is deliberate and the supported`,
    '        workflow is documented. Reason: completed (Done).',
    `      - ${formatOutcome('cannot-reproduce')}: the failure could not be reproduced or`,
    "        confirmed, and nothing changed. Reason: not planned (Won't do).",
    '',
    '      Close duplicates as duplicates without a resolution label, linking the',
    '      primary item.',
    '   1. Ask with the `question` tool whether to post the comment and close the',
    '      item.',
    '   1. For GitLab, post the comment with `gitlab_create_work_item_note` or',
    '      `glab api --hostname <host>`. Then call `close_gitlab_vent` with the full',
    '      issue URL and the approved resolution label, if any. The tool checks',
    '      both the closed state and the requested label in the REST response.',
    '      If the tool is unavailable, use the Issues REST API via',
    '      `glab api --hostname <host> --method PUT projects/<url-encoded-project>/issues/<iid> -f state_event=close -f add_labels=<label>`.',
    '      Omit `add_labels` when no resolution label applies. Check the response',
    '      for the closed state and the requested label. Do not use `gitlab_update_work_item` for this step.',
    '      For GitHub, post the comment with `gh issue comment <issue-url> --body <text>`.',
    '      Then call `close_github_vent` with the full issue URL and the approved',
    '      resolution label, if any, for the completed outcomes. The tool checks both',
    '      the closed state and the requested label in the REST response.',
    `      For duplicates and for ${formatOutcome('cannot-reproduce')}, or when the tool is`,
    '      unavailable, add the label (when used) with',
    '      `gh issue edit <issue-url> --add-label <label>`, then run',
    '      `gh issue close <issue-url>` (adding',
    `      \`--reason "not planned"\` for ${formatOutcome('cannot-reproduce')}, or`,
    '      `--reason duplicate --duplicate-of <primary>` for duplicates).',
    ...(fileDestinations.length > 0
      ? [
          '      For Markdown file entries, append the approved `### Resolution` subsection',
          '      to the matching `## <title>` section or remove the resolved section.',
        ]
      : []),
    reportUncommitted,
  ];
}

export function buildResolveVentSkill(options: ResolvedVentOptions): Skill.Info {
  const examples = summarizeDestinationExamples(options.destinations);
  const description =
    `Resolve friction items recorded by the OpenCode \`vent\` tool${examples}. ` +
    'Use when asked to address, fix, triage, prioritize, implement, resolve, ' +
    'batch-resolve, clear the backlog of, or close a vent or friction item, or when a ' +
    'request mentions a vent destination.';

  const destinationLines = Object.entries(options.destinations).map(([name, config]) =>
    describeDestinationTarget(name, config),
  );

  const schemeDestinations = Object.entries(options.destinations).filter(
    ([, config]) =>
      config.type !== 'file' &&
      (config.categoryLabelPrefix !== undefined || config.allowedLabelPrefixes !== undefined),
  );
  const schemeGuidance =
    schemeDestinations.length > 0
      ? [
          '',
          'When a destination defines a label scheme, the `vent` tool scopes `category` with the',
          "destination's `labels.category` prefix automatically. Extra labels in `labels` must follow",
          "the destination's allowed prefixes; a label outside the scheme fails the call with the",
          'allowed prefixes named.',
        ]
      : [];

  const content = [
    '# Resolve vent',
    '',
    'A vent records friction that an agent hit in a tool, doc, skill, permission, or',
    'workflow. Fix the root cause so future sessions do not hit the same friction.',
    '',
    '## Where vents live',
    '',
    ...(destinationLines.length > 0
      ? destinationLines
      : ['- Configured under the `opencode-vent` plugin options in `opencode.json`.']),
    ...schemeGuidance,
    '',
    '## Workflow',
    '',
    '1. **Skill-first gate.** Work a vent item only through this skill’s workflow. If you',
    '   picked up a vent item after context compaction or a hand-off and this workflow is no',
    '   longer fully in context, reload `resolve-vent` and restart from here before touching',
    '   the issue again.',
    '1. **Set the target.** When resolving a GitLab issue/work item or GitHub issue and',
    '   `set_session_target` is available, call `set_session_target` with its full URL',
    '   before reading it. This only updates local session metadata, so treat it as',
    '   best-effort: if a call fails twice, continue the item work without it and note',
    '   the missed update in the final summary.',
    '1. **Assign the user.** When starting work on a GitLab issue/work item or GitHub',
    '   issue, assign the current user to it if they are not already assigned:',
    '   - **GitLab**: get the current user with `gitlab_get_current_user` and update',
    '     `assignee_ids` with `gitlab_update_work_item`, or resolve their username',
    '     with `glab api --hostname <host> user` and run',
    '     `glab issue update <issue-url> --assignee +<username>`.',
    '   - **GitHub**: run `gh issue edit <issue-url> --add-assignee @me`.',
    '1. **Mark work in progress.** If the issue has a workflow status, set it to',
    '   **In progress** (or the configured equivalent, such as **In dev**) when you',
    '   start work. In these commands, set `HOST` to the issue’s forge hostname and',
    '   `STATUS` to the exact configured name for the transition.',
    '   - **GitLab**: check `allowedStatuses` on the work item type’s',
    '     `WorkItemWidgetDefinitionStatus`. Use the work item’s global ID as',
    '     `WORK_ITEM_GID`, and a status such as `In dev` or `In review`:',
    '',
    '     ```sh',
    '     glab api --hostname "$HOST" graphql -f id="$WORK_ITEM_GID" -f status="$STATUS" \\',
    "       -f query='mutation($id: WorkItemID!, $status: String!) {",
    '         workItemUpdate(input: {id: $id, statusWidget: {name: $status}}) {',
    '           errors',
    '         }',
    "       }'",
    '     ```',
    '',
    '     Check both top-level and mutation `errors` in the response.',
    '   - **GitHub**: check `gh issue view "$ISSUE_URL" --json projectItems`. An',
    '     empty `projectItems` array can mean the active credential cannot see the',
    '     board. Before concluding there is no membership, verify access to the',
    '     expected board with:',
    '',
    '     ```sh',
    '     GH_HOST="$HOST" gh project view "$PROJECT_NUMBER" --owner "$PROJECT_OWNER"',
    '     ```',
    '',
    '     If the board is unknown, use',
    '     `GH_HOST="$HOST" gh project list --owner "$PROJECT_OWNER"` for the likely',
    '     owner. An empty list only covers projects visible to that credential.',
    '     Check a known board’s items directly if membership is still unclear.',
    '',
    '     If Projects access is blocked, report that the status was not updated,',
    '     give the actual error, and continue the issue work. For OAuth or classic',
    '     tokens, `read:project` allows reads and `project` allows writes. For',
    '     fine-grained credentials, check the corresponding Projects permissions',
    '     and access to the board. Ask the user before changing credentials or scopes.',
    '     The user can also update the status on the board if they have write access.',
    '',
    '     For an existing project item, get `PROJECT_ID` from `gh project view`,',
    '     match the full issue URL in `gh project item-list` to get `ITEM_ID`, and',
    '     get the `STATUS_FIELD_ID` and exact `STATUS_OPTION_ID` from',
    '     `gh project field-list`. Use `--format json` and the same host, project',
    '     owner, and project number for each lookup. Fetch enough items and fields',
    '     to find the match. Then update and verify the new status:',
    '',
    '     ```sh',
    '     GH_HOST="$HOST" gh project item-edit --id "$ITEM_ID" --project-id "$PROJECT_ID" \\',
    '       --field-id "$STATUS_FIELD_ID" --single-select-option-id "$STATUS_OPTION_ID"',
    '     ```',
    '',
    '   - **Other workflows**: use the destination’s established status labels if it',
    '     uses them to track progress.',
    '',
    '   Skip the transition if there is no matching status or the entry is in a',
    '   Markdown file. Keep the issue open.',
    '1. **Read the item.**',
    '   - **GitLab**: read the description and all notes with `gitlab_get_work_item`',
    '     and `gitlab_get_work_item_notes`, or `glab issue view <issue-url>` /',
    '     `glab api --hostname <host>`.',
    '   - **GitHub**: run `gh issue view <issue-url> --json body,comments` and read',
    '     the `body` and `comments` fields. Do not use `--comments`. When output is',
    '     piped, `--comments` prints only the comments, so an issue without',
    '     comments returns nothing (exit 0).',
    '   - **Markdown file**: read the `## <title>` section and its `### Occurrence`',
    '     subsections.',
    '',
    '   Read all comments and notes, not just the description: earlier attempts may',
    '   have left investigation findings there, such as failing commands, error',
    '   output, hypotheses, or reproduction steps. Build on that evidence instead of',
    '   repeating the work, and verify a claim in a comment before relying on it.',
    '',
    '   The collapsible `Session metadata` block records the timestamp, category,',
    '   working directory, repository remote, forge project URL, branch, and',
    '   session ID. Vents to an unrelated destination omit the checkout rows but',
    '   keep the session ID.',
    '1. **Name the session.** OpenCode names the session after the first message, which',
    '   usually gives a generic title such as `agent-friction issue #83`. When you resolve one',
    '   item, call `set_session_title` with the item title, so the session list shows the',
    '   friction. Treat the rename as best-effort: if the call fails, continue the item work',
    '   without renaming.',
    '1. **Find the original session.** When `search_sessions` is available, call it',
    '   with that `session_id`, a query taken from the friction text, and',
    '   `include: ["tools"]` to inspect the failing call, its error output, and',
    '   whether the user had approved the action.',
    '1. **Look for duplicates.** Check open and closed items in the destination',
    '   (`gitlab_list_issues` or `glab api --hostname <host>` for GitLab,',
    '   `gh issue list -R <host/owner/repo> --state all` for GitHub, or other sections in',
    '   the Markdown log). Resolve items with the same root cause together, and add',
    '   all of them to `set_session_target` when available.',
    ...describeClosedDuplicateGuidance(options.destinations),
    '1. **Find the root cause.** Reproduce the failure, or confirm it in the',
    '   configuration, plugin code, skill, script, or documentation involved. Decide',
    '   whether the behavior is intended:',
    '   - **Intended** (such as a deliberate permission rule or guard): keep it, and',
    '     document the supported workflow where the agent reads it before hitting the',
    '     friction.',
    '   - **Unintended**: fix the configuration, plugin, script, or documentation.',
    '   - **Unenforced instruction**: when agents do not reliably follow an instruction',
    '     or standard, such as commit message conventions, prefer a mechanical check',
    '     (a git hook, linter, or CI step) over another reminder, so compliance no',
    '     longer depends on memory. Keep the rule documented where agents read it too.',
    '   - **Upstream reports**: before drafting a bug report or feature request for',
    '     another project, attribute the failing tool or component to its provider.',
    '     Check the plugin and MCP server entries in `opencode.json`, and the package',
    '     that exports the tool. Shipping with OpenCode does not make a tool OpenCode',
    '     core: a plugin or MCP server can provide it. File the report in the',
    '     repository that owns the code, and cite the ownership evidence in the report.',
    '',
    '   When the fix involves a real choice, ask the user with the `question` tool',
    '   before building it.',
    '1. **Review and verify the fix.** Follow the repository review flow and run the',
    '   tests or checks that cover the changed files.',
    ...describeChangeRequestStep(options.destinations),
    '1. **Mark work in review.** When the fix or resolution is ready for the user',
    '   to review, use the same workflow to set the issue’s status to **In review**',
    '   or its configured equivalent, if available. Do this before asking for',
    '   close-out approval.',
    ...describeCloseOutSteps(options.destinations),
  ].join('\n');

  return {
    id: RESOLVE_VENT_SKILL_ID as Skill.ID,
    name: RESOLVE_VENT_SKILL_ID as Skill.Name,
    description,
    path: `skill://${RESOLVE_VENT_SKILL_ID}/SKILL.md` as Skill.Info['path'],
    content,
  };
}
