// The desktop part for OpenCode Rune: /search-session opens a dialog that
// searches session titles, messages, and tool output through the server part's
// RPC, and opens the picked session in a tab. The view model bundles from
// src/gui-views.ts into gui/views.js.
const ui = require('@opencode/ui');
const { createDesktopSearch, stateTitle, toOptions } = require('./views.js');

// The server part's RPC id.
const RPC_ID = 'opencode-session-finder';

function setup(ctx) {
  const Server = ctx.GetService('Server');
  const Sessions = ctx.GetService('Sessions');
  const Dialog = ctx.GetService('Dialog');
  const Tabs = ctx.GetService('Tabs');
  const changed = ctx.CreateSignal();
  const editor = ctx.CreateEditor('');

  let disposed = false;
  // The last search state the dialog renders.
  let state;

  // The RPC contract wraps results in `{ output: ... }`; the typed TUI client
  // unwraps it, this raw call must too. The routed session scopes the search,
  // like the legacy dialog scoped it to its server's sessions.
  async function search(request) {
    const session = Sessions.Routed();
    const res = await Server.RpcAsync(RPC_ID, 'search', {
      ...request,
      ...(session ? { sessionID: session.id, directory: session.directory } : {}),
    });

    if (!res.ok) throw new Error(res.error ?? `Session search failed (${res.status})`);

    return res.json?.output ?? res.json;
  }

  const searchFlow = createDesktopSearch(
    search,
    (next) => {
      if (disposed) return;

      state = next;
      changed.Fire();
    },
  );

  // A new query supersedes a running search, like the legacy edit guard.
  editor.Changed.Connect(() => {
    if (state && editor.Text().trim() !== state.query) {
      searchFlow.cancel();
      state = undefined;
    }

    changed.Fire();
  });

  const submit = () => {
    if (!state?.searching) void searchFlow.run(editor.Text());
  };

  editor.Submitted.Connect(() => submit());

  function open(sessionId) {
    Dialog.Close();
    Tabs.Open({ sessionId, focus: true });
  }

  ctx.AddDialog({
    id: 'search',
    title: 'Search session messages',
    // No view.Memo: a memo whose version omits editor.Version() evicts the
    // editor's tracked reads and drops the field's focus
    // (anomalyco/opencode#74815). The surface memo tracks the editor itself.
    render: () => {
      const current = state;
      const results = current?.result
        ? toOptions(current.result.sessions, current.titleCount)
        : [];
      const status = !current?.query
        ? ''
        : current.error ?? stateTitle({ ...current, failed: false });
      const scoped = Boolean(Sessions.Routed());

      return ui.col({ gap: 12, pad: 16, w: 'full' }, [
        ui.field({
          editor,
          placeholder: 'Enter a keyword or phrase',
          icon: 'search',
          clearable: true,
          w: 'full',
        }),
        ui.row({ gap: 8 }, [
          ui.button({
            text: 'Search',
            variant: 'contrast',
            disabled: !editor.Text().trim() || current?.searching,
            onPress: submit,
          }),
        ]),
        ui.text(status, { size: 12, color: 'text-weak' }),
        ...ui.each(
          results,
          (option) => option.value,
          (option) => option.description,
          (option) =>
            // The host centers button labels, so the rows are plain text
            // in a clickable column, the way the app's own lists read.
            ui.col(
              {
                gap: 2,
                key: option.value,
                cursor: 'pointer',
                hover: 'surface-hover',
                press: 'surface-press',
                onPress: () => open(option.value),
              },
              [
                ui.text(option.title, { weight: 'medium', wrap: true }),
                ui.text(scoped ? `${option.category} · ${option.description}` : option.description, {
                  size: 12,
                  color: 'text-weak',
                  wrap: true,
                }),
              ],
            ),
        ),
      ]);
    },
  });

  ctx.AddCommand({
    id: 'search',
    title: 'Search session messages',
    description: 'Search titles, messages, and tool output',
    keywords: 'session finder search history',
    group: 'Session',
    section: 'session',
    bind: 'mod+alt+f',
    slash: { name: 'search-session', arguments: true },
    run: (input) => {
      editor.SetText(input ?? '');
      state = undefined;
      changed.Fire();

      if (input?.trim()) void searchFlow.run(input);

      Dialog.Open('search');
    },
  });

  ctx.Disposing.Connect(() => {
    disposed = true;
    searchFlow.cancel();
  });
}

module.exports = { setup };
