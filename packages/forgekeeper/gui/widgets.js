// Shared UI node builders for the desktop part's panels and dialog. The
// view models come from the bundled views.js; this module turns them into
// host nodes.
const ui = require('@opencode/ui');

// View-model tones to the app's semantic color tokens.
const TONE_COLORS = {
  success: 'status-success',
  warning: 'status-warning',
  error: 'status-danger',
  muted: 'text-weak',
};

const CARD = Object.freeze({ gap: 6, pad: 10, radius: 8, fill: 'surface-1' });
const PANEL = Object.freeze({ w: 'full', pad: 12, gap: 12 });
// A clickable row in a popover menu, such as the composer pill's. The
// hover/press highlight carries the padding, so the row reads as one item.
const MENU_ROW = Object.freeze({
  gap: 8,
  align: 'center',
  px: 8,
  py: 4,
  cursor: 'pointer',
  hover: 'surface-hover',
  press: 'surface-press',
});

function toneColor(tone) {
  return tone ? TONE_COLORS[tone] : undefined;
}

function panel(children) {
  return ui.col(PANEL, children);
}

// A quiet one-line notice, such as "Forgekeeper is not installed on NAS".
function notice(message, tone) {
  return ui.text(message, { wrap: true, color: tone ? toneColor(tone) : 'text-weak' });
}

// An interactive line: the value opens a URL in the browser.
function link(content, url, onOpen) {
  return ui.box({ onPress: () => onOpen(url), cursor: 'pointer', shrink: true }, [
    ui.text(content, { color: 'text-interactive', weight: 'semibold' }),
  ]);
}

// A "Label: value" row. The value takes the tone's color, and becomes a link
// when the row carries a URL.
function field(row, onOpen) {
  const color = toneColor(row.tone);
  const value = ui.text(row.value, {
    weight: 'semibold',
    wrap: true,
    ...(color ? { color } : {}),
  });

  return ui.row({ gap: 4, align: 'center' }, [
    ui.text(`${row.label}: `, { color: 'text-weak' }),
    row.url ? link(row.value, row.url, onOpen) : value,
  ]);
}

function card(children) {
  return ui.col(CARD, children);
}

function button(label, options = {}) {
  return ui.button({
    text: label,
    size: 'small',
    ...(options.icon ? { icon: options.icon } : {}),
    ...(options.loading ? { loading: true } : {}),
    ...(options.disabled ? { disabled: true } : {}),
    ...(options.danger ? { variant: 'contrast' } : {}),
    onPress: options.onPress,
  });
}

// A small heading above a group of rows, such as a checkout's directory.
function groupLabel(label) {
  return ui.text(label, { size: 11, weight: 'semibold', color: 'text-weak' });
}

module.exports = {
  CARD,
  MENU_ROW,
  PANEL,
  TONE_COLORS,
  button,
  card,
  field,
  groupLabel,
  link,
  notice,
  panel,
  toneColor,
};
