// The desktop part for OpenCode Rune: a composer pill and side panel showing
// the prompt-cache state of the session they show, tips through toasts and
// notifications, and /cache to open the panel. The coach logic runs
// unmodified; the view model in gui/views.js adapts host snapshots and server
// reads onto its data contract.
const ui = require('@opencode/ui');
const {
  aboutUsd,
  createDesktopCoach,
  createNotices,
  createTipGate,
  mapMessages,
  mapModels,
  mapProviders,
  mapSession,
  parseOptions,
  pillLabel,
  shortName,
} = require('./views.js');

// The server part's RPC id, and the read limits the adapter uses.
const RPC_ID = 'opencode-cache-coach';
const DETAILS = 'details';
const MESSAGE_LIMIT = 100;
const EXPIRING_TOAST = { title: 'Prompt cache may expire soon' };

function setup(ctx) {
  const Server = ctx.GetService('Server');
  const Sessions = ctx.GetService('Sessions');
  const Composer = ctx.GetService('Composer');
  const Toast = ctx.GetService('Toast');
  const Notifications = ctx.GetService('Notifications');
  const Layout = ctx.GetService('Layout');
  const Tabs = ctx.GetService('Tabs');
  const changed = ctx.CreateSignal();

  let disposed = false;
  // The clock tick the panel's countdown redraws on.
  let nowVersion = 0;
  // The busy-flip time per session, standing in for the legacy step-start
  // clock the misses compare against.
  const starts = new Map();
  // Tips already shown, keyed by session and tip, like the legacy gate.
  const shown = new Set();
  const gate = createTipGate({
    has: (key) => shown.has(key),
    add: (key) => shown.add(key),
    remove: (key) => shown.delete(key),
  });

  // Server reads the coach consumes synchronously, refreshed outside the
  // render: per-session message lists (oldest first), and per-directory
  // model and provider catalogs. Config documents are the coach's own cache.
  const messageCache = new Map();
  const catalogCache = new Map();
  const catalogKey = (location) => location?.directory ?? '';

  const directoryOptions = (directory) => (directory ? { directory } : undefined);

  async function fetchMessages(sessionID) {
    const res = await Server.RequestAsync(
      'GET',
      `/api/session/${sessionID}/message?order=desc&limit=${MESSAGE_LIMIT}`,
    );

    if (!res.ok) return messageCache.get(sessionID);

    const messages = mapMessages(res.json);

    messageCache.set(sessionID, messages);
    return messages;
  }

  // Makes sure the session's messages are loading, so the first renders that
  // need them show the empty state until the read lands and the redraw fires.
  function ensureMessages(sessionID) {
    if (messageCache.has(sessionID) || disposed) return;

    messageCache.set(sessionID, []);
    task.spawn(async () => {
      await fetchMessages(sessionID);
      changed.Fire();
    });
  }

  async function fetchCatalog(location) {
    const key = catalogKey(location);
    const options = directoryOptions(location?.directory);
    const [modelsRes, providersRes] = await Promise.all([
      Server.RequestAsync('GET', '/api/model', undefined, options),
      Server.RequestAsync('GET', '/api/provider', undefined, options),
    ]);

    catalogCache.set(key, {
      models: modelsRes.ok ? mapModels(modelsRes.json) : undefined,
      providers: providersRes.ok ? mapProviders(providersRes.json) : undefined,
    });
    changed.Fire();
  }

  // The coach's catalog `sync` becomes this refetch.
  async function syncCatalog(location) {
    await fetchCatalog(location);
  }

  async function fetchConfig(location) {
    const res = await Server.RequestAsync(
      'GET',
      '/api/config',
      undefined,
      directoryOptions(location?.directory),
    );

    return res.ok && Array.isArray(res.json) ? res.json : [];
  }

  function visible(sessionID) {
    return Sessions.Open().some((open) => open.id === sessionID) || Sessions.Routed()?.id === sessionID;
  }

  function openDetails(sessionId) {
    Layout.OpenPanel(DETAILS, { sessionId });
  }

  function toast(sessionID, input) {
    Toast.Show({
      title: input.title,
      description: input.message,
      duration: 12_000,
      actions: [
        {
          label: 'Show prompt cache',
          run: () => {
            Tabs.Open({ sessionId: sessionID, focus: true });
            openDetails(sessionID);
          },
        },
      ],
    });
  }

  function showTip(sessionID, tip) {
    const taken = gate.take(sessionID, tip);

    if (!taken) return;

    toast(sessionID, taken);
    if (taken.attention)
      Notifications.Notify({
        id: `cache-coach:${sessionID}:${taken.key}`,
        title: taken.title,
        body: taken.message,
        sessionId: sessionID,
      });
  }

  const coach = createDesktopCoach({
    // `ctx.options` arrived in contract 1.20; an older host leaves it missing
    // and parseOptions's defaults take over.
    settings: parseOptions(ctx.options),
    session: (sessionID) => mapSession(Sessions.Get(sessionID)),
    status: (sessionID) => (Sessions.Get(sessionID)?.busy ? 'running' : 'idle'),
    cost: (sessionID) => Sessions.Get(sessionID)?.cost ?? 0,
    messages: (sessionID) => messageCache.get(sessionID) ?? [],
    models: (location) => catalogCache.get(catalogKey(location))?.models,
    providers: (location) => catalogCache.get(catalogKey(location))?.providers,
    sync: syncCatalog,
    config: fetchConfig,
    // The routed session's selection, as the legacy composer read did.
    selectedModel: (sessionID) => {
      const session = Sessions.Routed();
      const model = session?.id === sessionID ? Composer.Model() : undefined;

      return model ? { providerID: model.providerId, id: model.modelId } : undefined;
    },
    // The host's busy-flip time stands in for the legacy step-start clock.
    startedAt: (sessionID) => starts.get(sessionID)?.at,
  });

  const notices = createNotices({
    running: (sessionID) => Sessions.Get(sessionID)?.busy === true,
    deliver: (notice) => deliver(notice),
  });

  function deliver(notice) {
    if (!visible(notice.sessionID)) return;

    toast(notice.sessionID, { ...EXPIRING_TOAST, message: notice.description });
    Notifications.Notify({
      id: `cache-coach:${notice.sessionID}:${notice.stepID}`,
      ...EXPIRING_TOAST,
      body: notice.description,
      sessionId: notice.sessionID,
    });
  }

  // Asks the session's server what changed in the request. Skips the tip when
  // the server can't compare the request, such as after a restart.
  async function explain(sessionID, miss) {
    const directory = Sessions.Get(sessionID)?.directory;

    try {
      const res = await Server.RpcAsync(
        RPC_ID,
        'diagnose',
        { sessionID, age: Math.max(0, Date.now() - miss.started) },
        directoryOptions(directory),
      );

      if (!res.ok) return;

      const output = res.json?.output ?? res.json;

      if (!output?.diagnosis) return;

      const tip = coach.diagnosed(sessionID, miss, output.diagnosis);

      if (visible(sessionID)) showTip(sessionID, tip);
    } catch {
      // An older or missing server part has no `diagnose` method.
    }
  }

  // Detects a finished step by comparing the session's last completed
  // assistant message, which replaces the legacy synthesized step events.
  function lastAssistant(messages) {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];

      if (message.type === 'assistant' && message.tokens && message.model) return message;
    }

    return undefined;
  }

  const stepSeen = new Map();
  const toolsSeen = new Map();
  const compactionSeen = new Map();

  function toolTexts(part) {
    const output = part.state?.output ?? part.output;

    if (!Array.isArray(output)) return [];

    return output.filter((entry) => entry.type === 'text' && typeof entry.text === 'string');
  }

  function deliverTools(sessionID, last) {
    let ids = toolsSeen.get(sessionID);

    if (!ids) {
      ids = new Set();
      toolsSeen.set(sessionID, ids);
    }

    for (const part of last.content ?? []) {
      if (part.type !== 'tool' || ids.has(part.id)) continue;

      ids.add(part.id);
      if (!visible(sessionID)) continue;

      const content = toolTexts(part);

      if (!content.length) continue;

      const tip = coach.toolOutput({
        sessionID,
        assistantMessageID: last.id,
        id: part.id,
        content,
      });

      if (tip) showTip(sessionID, tip);
    }
  }

  function ingestCompaction(sessionID, messages) {
    let ids = compactionSeen.get(sessionID);

    if (!ids) {
      ids = new Set();
      compactionSeen.set(sessionID, ids);
    }

    let compacted = false;

    for (const message of messages) {
      if (message.type !== 'compaction' || message.status !== 'completed' || ids.has(message.id))
        continue;

      ids.add(message.id);
      compacted = true;
    }

    if (!compacted) return false;

    gate.compacted(sessionID);
    coach.compacted(sessionID);
    return true;
  }

  async function handleMessages(sessionID) {
    const messages = await fetchMessages(sessionID);

    if (disposed || !messages) return;

    if (ingestCompaction(sessionID, messages)) return;

    const last = lastAssistant(messages);

    if (!last) return;

    deliverTools(sessionID, last);

    const previous = stepSeen.get(sessionID);
    const completed = last.time?.completed !== undefined || statusIsIdle(sessionID);
    const changedStep =
      !previous || previous.id !== last.id || (!previous.completed && completed);

    if (!changedStep) return;

    stepSeen.set(sessionID, { id: last.id, completed });

    if (last.error) coach.stepFailed({ sessionID, assistantMessageID: last.id });

    const result = coach.stepEnded(
      {
        sessionID,
        assistantMessageID: last.id,
        tokens: last.tokens,
        ...(last.finish !== undefined ? { finish: last.finish } : {}),
      },
      visible(sessionID),
    );

    if (!result) return;

    notices.set(sessionID, result.notice);
    for (const tip of result.tips) showTip(sessionID, tip);
    if (result.miss) task.spawn(() => explain(sessionID, result.miss));
  }

  function statusIsIdle(sessionID) {
    return Sessions.Get(sessionID)?.busy !== true;
  }

  function invalidate(sessionID) {
    if (!sessionID || disposed) return;

    ensureMessages(sessionID);
    task.spawn(async () => handleMessages(sessionID));
  }

  // Message events invalidate the session's read; session events track the
  // step start and clear the pending expiry notice, like the legacy step
  // events did; config events drop the coach's config and catalog caches.
  Server.OnEvent('message.').Connect((event) => {
    const data = event.data ?? {};
    const sessionID =
      data.sessionID ?? data.info?.sessionID ?? data.info?.id ?? data.part?.sessionID;

    invalidate(sessionID);
  });

  Server.OnEvent('session.').Connect((event) => {    const data = event.data ?? {};
    const sessionID = data.sessionID ?? data.info?.sessionID ?? data.info?.id;

    if (!sessionID || disposed) return;

    if (Sessions.Get(sessionID)?.busy === true) {
      if (!starts.has(sessionID)) {
        starts.set(sessionID, { at: Date.now() });
        coach.prepare(sessionID);
        notices.set(sessionID, undefined);
      }
    } else {
      starts.delete(sessionID);
    }

    changed.Fire();
  });

  // Config events drop the coach's config cache and the catalog cache, and
  // refetch the catalogs the window already uses.
  Server.OnEvent('config.').Connect(() => {
    coach.configUpdated();

    const keys = [...catalogCache.keys()];

    catalogCache.clear();
    task.spawn(async () => {
      for (const key of keys) await fetchCatalog(key ? { directory: key } : undefined);
      changed.Fire();
    });
  });

  Sessions.Changed.Connect(() => changed.Fire());
  Sessions.RoutedChanged.Connect(() => changed.Fire());

  // The notice clock: the panel's countdown redraws once a second and pending
  // expiry notices deliver on time, like the legacy interval.
  function tick() {
    if (disposed) return;

    nowVersion += 1;
    notices.check(Date.now());
    changed.Fire();
    task.delay(1, tick);
  }

  task.delay(1, tick);

  const viewOf = (sessionID) => coach.view(sessionID, Date.now());

  ctx.AddComposerPill({
    id: 'cache',
    show: (props) => {
      ensureMessages(props.sessionId);

      const current = viewOf(props.sessionId).indicator;

      if (!current) return undefined;

      return {
        icon: 'status',
        label: pillLabel(current.text),
        ...(current.tone === 'muted' ? {} : { tone: current.tone }),
        title: 'Prompt cache',
      };
    },
    run: (props) => openDetails(props.sessionId),
  });

  ctx.AddPanel({
    id: DETAILS,
    title: 'Prompt cache',
    description: 'Token pricing, cache lifetime, and compaction savings',
    width: 420,
    pane: 'side',
    list: (sessionId, open) =>
      open.includes(DETAILS) ? [{ instance: DETAILS, title: 'Prompt cache' }] : [],
    render: (view, props) =>
      view.Memo('details', `${changed.Version()}:${nowVersion}`, () => {
        ensureMessages(props.sessionId);

        const value = viewOf(props.sessionId);
        const lines = coach.describe(props.sessionId, Date.now());
        const groups = [[]];

        for (const line of lines) {
          if (line) groups[groups.length - 1].push(line);
          else groups.push([]);
        }

        const children = [ui.text('Prompt cache', { size: 13, weight: 'semibold' })];

        for (const group of groups.filter((section) => section.length))
          children.push(
            ui.col(
              { gap: 2 },
              group.map((line) => ui.text(line, { size: 13 })),
            ),
          );

        if (value.alternative)
          children.push(
            ui.col({ gap: 2 }, [
              ui.text(
                `Compacting on ${shortName(value.alternative.name)} costs ${aboutUsd(value.alternative.cost)}.`,
                { size: 13 },
              ),
              ui.text('Switch to it, run /compact, then switch back.', { size: 13, color: 'text-weak' }),
            ]),
          );

        const notice = notices.get(props.sessionId);

        if (notice)
          children.push(ui.text(notice.description, { size: 13, color: 'text-weak' }));

        return ui.col({ gap: 12, pad: 16, w: 'full' }, children);
      }),
  });

  ctx.AddCommand({
    id: 'details',
    title: 'Show prompt cache status',
    description: 'Token pricing, cache lifetime, and compaction savings',
    keywords: 'prompt cache tokens cost compaction',
    group: 'Cache',
    slash: { name: 'cache' },
    enabled: () => Boolean(Sessions.Routed()),
    run: () => {
      const session = Sessions.Routed();

      if (session) openDetails(session.id);
    },
  });

  // Model-switch tips: the composer has no model-changed signal, so re-read
  // the selection on its picker and session signals and compare, as
  // model-prices does. A changed model within the same session tips; routing
  // another session only re-baselines.
  let lastSeen;

  function checkSwitch() {
    const session = Sessions.Routed();

    if (!session) {
      lastSeen = undefined;
      return;
    }

    const model = Composer.Model();
    const key = model ? `${model.providerId}/${model.modelId}` : undefined;

    if (!key) {
      lastSeen = undefined;
      return;
    }

    const previous = lastSeen;

    lastSeen = { sessionID: session.id, key };
    if (!previous || previous.sessionID !== session.id || previous.key === key) return;

    ensureMessages(session.id);
    showTip(session.id, coach.switchTip(session.id, { providerID: model.providerId, id: model.modelId }));
  }

  Composer.PickerChanged.Connect(() => checkSwitch());
  Sessions.Changed.Connect(() => checkSwitch());
  Sessions.RoutedChanged.Connect(() => checkSwitch());
  checkSwitch();

  ctx.Disposing.Connect(() => {
    disposed = true;
  });
}

module.exports = { setup };
