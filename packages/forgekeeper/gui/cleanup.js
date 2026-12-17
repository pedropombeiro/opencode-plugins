// The cleanup dialog's body, from the cleanupView model in views.js. The host
// wires the actions in setup.js.
const ui = require('@opencode/ui');
const { button, card, groupLabel, notice } = require('./widgets.js');

function row(view, host) {
  const isWorktree = view.kind === 'worktree';
  const busy = host.cleaningKey === view.key;

  return ui.row({ w: 'full', gap: 12, align: 'center' }, [
    ui.col({ gap: 2, grow: 1, shrink: true, minW: 0 }, [
      ui.box({ onPress: () => host.onOpenTab(view), cursor: 'pointer', shrink: true }, [
        ui.text(view.title, { weight: 'medium', shrink: true, noWrap: true, truncate: true }),
      ]),
      ui.text(view.meta, {
        size: 12,
        color: 'text-weak',
        shrink: true,
        noWrap: true,
        truncate: true,
      }),
    ]),
    button(isWorktree ? 'Remove' : 'Clean up', {
      icon: isWorktree ? 'trash' : 'archive',
      loading: busy,
      disabled: host.disabled || (isWorktree && !view.removable),
      onPress: () => (isWorktree ? host.onRemoveWorktrees([view.key]) : host.onCleanSession(view)),
    }),
  ]);
}

// The cleanup dialog's body. `host` carries the dialog actions and the busy
// state of the running cleanup.
function renderCleanup(model, host) {
  const children = [
    ui.text(model.title, { weight: 'semibold' }),
    ui.text(model.description, { size: 12, color: 'text-weak', wrap: true }),
  ];

  if (model.error) children.push(notice(model.error, 'error'));
  if (model.skipped > 0)
    children.push(
      notice(
        `Skipped ${model.skipped} session${model.skipped === 1 ? '' : 's'} whose target status could not be verified.`,
        'warning',
      ),
    );

  if (model.confirm)
    children.push(
      card([
        notice(model.confirm.summary, 'warning'),
        ui.row({ w: 'full', gap: 6, justify: 'end' }, [
          button('Cancel', {
            disabled: host.cleaningKey !== undefined,
            onPress: host.onCancelConfirm,
          }),
          button(model.confirm.label, {
            variant: 'contrast',
            icon: 'trash',
            disabled: host.cleaningKey !== undefined,
            onPress: host.onRemoveConfirmed,
          }),
        ]),
      ]),
    );

  if (model.progress) children.push(notice(model.progress));

  const hasRows = model.groups.some((group) => group.rows.length) || model.worktrees.length;

  if (!hasRows && !model.loading) {
    if (model.fallback) children.push(notice(model.fallback));
  } else {
    const list = [];

    for (const group of model.groups) {
      if (group.label) list.push(groupLabel(group.label));
      for (const item of group.rows) list.push(row(item, host));
    }
    if (model.worktrees.length) {
      list.push(groupLabel('Forgekeeper worktrees'));
      for (const item of model.worktrees) list.push(row(item, host));
    }
    children.push(
      ui.col({ gap: 2, scrollY: true, grow: 1, shrink: true, minW: 0, minH: 0 }, list),
    );
  }

  const footer = [
    button('Refresh', {
      icon: 'refresh',
      loading: model.loading,
      disabled: host.cleaningKey !== undefined,
      onPress: host.onRefresh,
    }),
  ];

  if (model.canRemoveWorktrees)
    footer.push(
      button(`Remove worktrees (${model.worktrees.filter((item) => item.removable).length})`, {
        icon: 'trash',
        loading: host.cleaningKey === 'all-worktrees',
        disabled: host.disabled,
        onPress: () => host.onRemoveWorktrees(null),
      }),
    );
  if (model.canCleanAll)
    footer.push(
      button(model.cleanAllLabel, {
        variant: 'contrast',
        icon: 'archive',
        loading: host.cleaningKey === 'all',
        disabled: host.disabled,
        onPress: host.onCleanAll,
      }),
    );

  children.push(ui.row({ w: 'full', gap: 8, justify: 'end' }, footer));

  return ui.col({ w: 'full', h: 'full', gap: 10, pad: 24 }, children);
}

module.exports = { renderCleanup };
