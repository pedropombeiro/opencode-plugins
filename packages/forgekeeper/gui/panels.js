// The status panel's and the feedback inbox's bodies, from the view models
// in views.js. The host wires the actions in setup.js.
const ui = require('@opencode/ui');
const { button, card, field, link, notice, panel } = require('./widgets.js');

const time = (at) => new Date(at).toLocaleTimeString();

function header(title, actions) {
  return ui.row({ w: 'full', justify: 'between', align: 'center' }, [
    ui.text(title, { weight: 'semibold' }),
    ...(actions.length ? [ui.row({ gap: 6 }, actions)] : []),
  ]);
}

// One tracked PR/MR's card: its links, next step, fields, and the review and
// approval details.
function requestCard(request, host) {
  const rows = [link(`${request.ref} ${request.title}`, request.url, host.onOpen)];

  if (request.nextStep) rows.push(field({ label: 'Next step', ...request.nextStep }, host.onOpen));

  rows.push(
    ui.col(
      { gap: 2 },
      request.fields.map((row) => field(row, host.onOpen)),
    ),
  );

  const review = [ui.text('Review and approval', { weight: 'semibold' })];

  for (const line of request.reviewDetails) {
    const separator = line.indexOf(': ');

    review.push(
      separator < 0
        ? ui.text(line)
        : field({ label: line.slice(0, separator), value: line.slice(separator + 2) }),
    );
  }
  if (request.review) {
    review.push(
      field({
        label: `${request.review.name} review`,
        value: request.review.label,
        ...(request.review.running ? { tone: 'warning' } : {}),
      }),
    );
  }
  if (request.awaitingReviewers.length) {
    review.push(
      field({
        label: 'Awaiting review',
        value: request.awaitingReviewers.map((username) => `@${username}`).join(', '),
      }),
    );
  }
  rows.push(ui.col({ gap: 2 }, review));

  if (request.reviewersPartial) rows.push(notice('Reviewer list is partial', 'warning'));
  if (request.headMismatch)
    rows.push(
      notice('Local HEAD differs from the head commit (unpushed or not fetched)', 'warning'),
    );

  return card(rows);
}

// The status panel's body. `host` carries the session's actions and whether
// the server supports Forgekeeper and has status on.
function renderStatus(model, host) {
  if (!host.supported)
    return panel([notice(`Forgekeeper is not installed on ${host.serverName}.`)]);
  if (!host.enabled) return panel([notice(`${model.noun} status is off.`)]);

  const children = [];

  children.push(
    header(model.title, [
      ...(model.ready
        ? [
            button('Clean up session', {
              icon: 'archive',
              onPress: () => host.onClean(host.sessionId),
            }),
          ]
        : []),
      button('Refresh', { icon: 'refresh', onPress: () => host.onRefresh() }),
    ]),
  );

  if (model.ready)
    children.push(
      ui.text(`✓ ${model.ready.reason} — ready to archive with /forge-cleanup.`, {
        color: 'status-success',
      }),
    );

  if (model.repository) {
    children.push(
      ui.col({ gap: 2 }, [
        field({ label: 'Repository', value: model.repository.path }),
        field({
          label: 'Branch',
          value: model.repository.pushesTo
            ? `${model.repository.branch} (pushes to ${model.repository.pushesTo})`
            : model.repository.branch,
        }),
      ]),
    );
  }
  if (model.sessionTarget)
    children.push(field({ label: 'Session target', value: model.sessionTarget }));

  for (const failure of model.failures) {
    children.push(
      card([
        ui.text('Unavailable', { weight: 'semibold', color: 'status-warning' }),
        ui.text(`${failure.url}\n${failure.reason}`, { color: 'status-warning' }),
      ]),
    );
  }

  if (model.requests.length) {
    for (const request of model.requests) children.push(requestCard(request, host));
  } else if (!model.fallback) {
    children.push(notice(`No ${model.noun} status available.`));
  }

  if (model.error)
    children.push(
      card([
        ui.text(`Last refresh failed at ${time(model.error.at)}`, {
          weight: 'semibold',
          color: 'status-danger',
        }),
        ui.text(model.error.message, { color: 'status-danger' }),
      ]),
    );
  if (model.fallback) {
    // The details message is multi-line, and its lines may carry URLs;
    // render each as a link when it does. It already carries the fetch
    // time, so the notice below stays quiet.
    const tone = model.error ? 'status-danger' : 'text-weak';

    for (const line of model.fallback.split('\n')) {
      if (!line) continue;
      const url = /https?:\/\/\S+/.exec(line)?.[0];
      children.push(url ? link(line, url, host.onOpen) : ui.text(line, { color: tone }));
    }
  }
  if (model.fetchedAt !== undefined && !model.fallback)
    children.push(notice(`Last fetched: ${time(model.fetchedAt)}`));

  return panel(children);
}

// One feedback inbox row, with its links and actions.
function feedbackCard(item, host) {
  const rows = [
    ui.text(item.blocking ? `🚧 ${item.title}` : item.title, {
      weight: 'semibold',
      ...(item.blocking ? { color: 'status-warning' } : {}),
    }),
    ui.text(item.facts, { color: 'text-weak' }),
  ];

  for (const detail of item.details) rows.push(ui.text(detail));

  if (item.links.length)
    rows.push(
      ui.col(
        { gap: 2 },
        item.links.map((itemLink) => link(itemLink.title, itemLink.value, host.onOpen)),
      ),
    );

  rows.push(
    ui.row(
      { gap: 6, wrap: true },
      item.actions.map((action) =>
        button(action.label, {
          disabled: host.busy,
          onPress: async () => {
            if (action.confirm) {
              const confirmed = await host.confirm(action.confirm);

              if (!confirmed) return;
            }
            await host.onItemAction(item.id, action.id);
          },
        }),
      ),
    ),
  );

  return card(rows);
}

// The feedback inbox's body. `host` carries the inbox actions.
function renderFeedback(model, host) {
  if (!host.supported)
    return panel([notice(`Forgekeeper is not installed on ${host.serverName}.`)]);

  const actions = [];

  if (host.canAct) {
    actions.push(
      button('Mark all as read', {
        disabled: model.unread === 0 || host.busy,
        onPress: () => host.onMarkAllRead(),
      }),
    );
    if (model.readCount > 0)
      actions.push(
        button(`Acknowledge read (${model.readCount})`, {
          disabled: host.busy,
          onPress: async () => {
            const confirmed = await host.confirm(model.confirmAcknowledge);

            if (confirmed) await host.onAcknowledgeRead();
          },
        }),
      );
    actions.push(
      button(model.paused ? 'Enable feedback inbox' : 'Pause monitoring', {
        disabled: host.busy,
        onPress: () => host.onTogglePause(),
      }),
    );
  }

  const children = [header(model.title, actions)];

  if (model.error)
    children.push(
      notice(`Could not load review updates: ${model.error}. Retrying automatically.`, 'error'),
    );

  if (!model.rows.length)
    children.push(
      notice(
        model.loaded ? 'No pending review updates for this session.' : 'Loading review updates…',
      ),
    );

  for (const item of model.rows) children.push(feedbackCard(item, host));

  return panel(children);
}

module.exports = { renderFeedback, renderStatus };
